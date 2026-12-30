// S0 writes, firewall on the standalone Gateway: a port forward made in the UI becomes a real DNAT
// that an outside client (the laptop's Wi-Fi on R1's upstream network) can use, and goes away on delete.
// R2 is the internal server; a runtime-only host route makes its replies return through R1 (lab wiring).
// HIL_COLUMN=monitored re-runs F1 on R2 (F1-MON; tests/hil/lib/dut.ts), forwarding to R1 (a host on R2's
// lan). R2 is a Wired AP with wan/wan6 disabled: no outside client can reach its wan, so F1-MON checks what is
// real on R2 (the uci redirect Flux writes, the DNAT fw4 loaded into dstnat_wan, gone after delete), R2 SSH +
// Flux before each Keep, and firewall byte-exact after; it claims no reachability from outside. F3 (device
// block in R1's forwarding) stays Gateway-only. Adopted: Port Forwarding is Managed by Gateway (skipped).
import { test, expect, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { GW, AP, sh, trySh, uciChanges, ubus, waitFor } from './lib/router';
import { signIn, openRoute, keepChanges, clickIfShown } from './lib/ui';
import { DUT, PEER, ON_AP, rowId, expectColumn, gwHasAdoptedAp } from './lib/dut';
import { skipAdopted, expectDutReachable, expectFw4Loaded, restoreFirewall, keepIfReachable, awaitDutBack } from './lib/fwcol';
import { proof } from './lib/proof';

skipAdopted();
test.beforeAll(expectColumn);
test.describe.configure({ mode: 'serial' });

const laptopWifiIp = execFileSync('sh', ['-c', "ip -4 -o addr show wlp4s0 | awk '{print $4}' | cut -d/ -f1"], { encoding: 'utf8' }).trim();
test.beforeAll(() => {
  if (!ON_AP) sh(AP, `ip route replace ${laptopWifiIp}/32 via ${GW} dev br-lan`);
});
let fw0 = '';
test.afterAll(async () => {
  if (!ON_AP) {
    trySh(AP, `ip route del ${laptopWifiIp}/32 via ${GW} dev br-lan`);
    return;
  }
  await awaitDutBack();
  if (fw0 && sh(DUT, 'uci export firewall') !== fw0) {
    console.log(`${rowId('F1')} afterAll: firewall differs; re-importing the start state`);
    restoreFirewall(DUT, fw0);
  }
});
/** The forward's internal server: R2 behind the Gateway, R1 on an AP's lan. */
const HOST = PEER;

/** R1's address on the upstream network (the interface with the default route). */
function wanIp(): string {
  const d = ubus<{ interface: { up: boolean; route?: { target: string; mask: number }[]; 'ipv4-address'?: { address: string }[] }[] }>(GW, 'network.interface', 'dump');
  return d.interface.find((i) => i.up && i.route?.some((r) => r.target === '0.0.0.0' && r.mask === 0))!['ipv4-address']![0]!.address;
}
/** HTTP status the laptop gets from R1's upstream address on a port ('000' = refused / no answer). */
const curlFromOutside = (port: number) =>
  execFileSync('sh', ['-c', `curl -s -o /dev/null -m 6 --interface wlp4s0 -w '%{http_code}' http://${wanIp()}:${port}/ || true`], { encoding: 'utf8' }).trim();
const redirects = () => sh(DUT, `uci show firewall | sed -n "s/^firewall\\.\\([^.]*\\)=redirect$/\\1/p"`).split('\n').filter(Boolean);

test(`@mutate @s0w ${rowId('F1')} Port forward wwan:8080 -> R2:80: firewall redirect, nft dnat, reachable from outside; delete closes it`, async ({ page }) => {
  expect(uciChanges(DUT)).toBe('');
  expectFw4Loaded();
  // Precondition: no forwards (a failed earlier run may have left HIL-web).
  if (redirects().length) sh(DUT, `for s in $(uci show firewall | sed -n "s/^firewall\\.\\([^.]*\\)\\.name='HIL-web'$/\\1/p"); do uci delete firewall.$s; done; uci commit firewall; fw4 reload`);
  expect(redirects(), 'precondition: no port forwards').toEqual([]);
  const start = sh(DUT, 'uci export firewall');
  if (ON_AP) fw0 = start;
  // Outside-client checks only on the Gateway (an AP's wan has no device, nothing can come in there).
  let direct = '';
  if (!ON_AP) {
    expect(curlFromOutside(8080), 'closed before').toBe('000');
    direct = execFileSync('sh', ['-c', `curl -s -o /dev/null -m 6 -w '%{http_code}' http://${AP}/ || true`], { encoding: 'utf8' }).trim();
    expect(direct, 'R2 web server answers on the LAN').not.toBe('000');
  }
  const dnatRe = new RegExp(`dport 8080 .*dnat ip to ${HOST.replace(/\./g, '\\.')}:80`);

  await signIn(page, DUT);
  await openRoute(page, 'port-forwarding');
  const main = page.locator('.main');
  await main.getByRole('button', { name: '+ Open access' }).click();
  await main.getByRole('button', { name: 'Custom' }).click();
  await main.getByRole('textbox', { name: 'Rule name' }).fill('HIL-web');
  await main.getByRole('textbox', { name: 'Target device IP' }).fill(HOST);
  await main.getByRole('textbox', { name: 'External port' }).fill('8080');
  await main.getByRole('textbox', { name: 'Internal port' }).fill('80');
  await main.getByRole('combobox', { name: 'Protocol' }).selectOption({ label: 'TCP' }).catch(() => main.getByRole('combobox', { name: 'Protocol' }).selectOption('tcp'));
  await main.getByRole('button', { name: 'Open access' }).last().click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Apply|Open|Confirm/ }), 6000);
  await keepIfReachable(page, 120_000);

  const [r] = redirects();
  expect(r, 'one redirect').toBeTruthy();
  const get = (o: string) => sh(DUT, `uci -q get firewall.${r}.${o} || true`);
  expect([get('src'), get('src_dport'), get('dest_ip'), get('dest_port'), get('target')]).toEqual(['wan', '8080', HOST, '80', 'DNAT']);
  expect(get('proto')).toMatch(/tcp/);
  expect(uciChanges(DUT)).toBe('');
  expect(sh(DUT, 'nft list chain inet fw4 dstnat_wan'), 'live dnat rule').toMatch(dnatRe);
  proof(rowId('F1'), 'the forward is in the settings and in the live rules');
  if (!ON_AP) {
    const outside = await waitFor(() => { const c = curlFromOutside(8080); return c !== '000' ? c : ''; }, 20_000);
    expect(outside, `outside client reaches R2 through the forward (R2 itself answers ${direct})`).toBe(direct);
    proof('F1', 'the outside client reaches the device');
  } else {
    expectDutReachable('with the forward');
    expect(sh(DUT, 'ping -c 3 -W 2 1.1.1.1 >/dev/null 2>&1 && echo ok || echo no'), 'the access point is online').toBe(
      'ok'
    );
    proof('F1-MON', 'the access point stays reachable and online');
  }

  // Delete in the UI: the forward must stop working.
  await page.reload();
  await signIn(page, DUT);
  await openRoute(page, 'port-forwarding');
  await expect(main).toContainText('HIL-web');
  await main.getByRole('button', { name: /Delete|Remove/ }).first().click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Delete|Remove|Close access/ }), 6000);
  await keepIfReachable(page, 120_000);
  expect(redirects()).toEqual([]);
  // AP: fw4 may drop an empty dstnat_wan chain; the Gateway keeps its strict read.
  const after = ON_AP ? (trySh(DUT, 'nft list chain inet fw4 dstnat_wan 2>/dev/null; true') ?? '') : sh(DUT, 'nft list chain inet fw4 dstnat_wan');
  expect(after).not.toContain('dport 8080');
  if (!ON_AP) expect(await waitFor(() => curlFromOutside(8080) === '000', 15_000), 'closed again from outside').toBe(true);
  expect([after.includes('dport 8080'), sh(DUT, 'uci export firewall') === start], 'closed, settings as before').toEqual([false, true]);
  if (ON_AP) proof('F1-MON', 'deleted: gone from both, settings as before');
  else proof('F1', 'deleted: closed, settings as before');
  if (ON_AP) {
    expect(sh(DUT, 'uci export firewall'), 'R2 firewall byte-exact').toBe(fw0);
    expect(uciChanges(DUT), 'nothing staged').toBe('');
    expectDutReachable('forward removed');
  }
});

/** R2 sends real traffic through R1 (runtime host route) and reports whether 1.0.0.1 answered. */
const viaR1Works = () =>
  /[1-9] packets received/.test(trySh(AP, `ip route replace 1.0.0.1/32 via ${GW} dev br-lan; ping -c2 -W2 1.0.0.1; ip route del 1.0.0.1/32 via ${GW} dev br-lan`, 20_000) ?? '');
const blockRules = () => sh(GW, `uci show firewall | grep -i "48:8c:78:8a:e4:79" || true`);

/** Block / Unblock Internet of one device: a button in the drawer its row in Devices opens. */
/** A question window. The device panel is a dialog too: its own Block button pressed again undoes the block. */
const askDialog = (page: Page) => page.locator('[role="dialog"]:not([aria-label="Device details"])');

async function openDeviceDrawer(page: Page, row: Locator): Promise<Locator> {
  const drawer = page.getByRole('dialog', { name: 'Device details' });
  if (!(await drawer.isVisible())) await row.locator('td').nth(1).click();
  await expect(drawer).toBeVisible();
  return drawer;
}

test('@mutate @s0w F3 Block internet for a device: firewall rule + nft, its traffic through R1 stops; unblock restores it', async ({ page }) => {
  test.skip(ON_AP, 'Gateway only: blocks R2 in R1\'s forwarding (not parameterised)');
  test.skip(gwHasAdoptedAp(), 'R2 is in the mesh, so it is not a device: F3b covers blocking');
  expect(uciChanges(GW)).toBe('');
  expect(blockRules(), 'precondition: R2 not blocked').toBe('');
  expect(viaR1Works(), 'baseline: R2 reaches 1.0.0.1 through R1').toBe(true);
  await signIn(page, GW);
  await openRoute(page, 'devices');
  const devRow = page.locator('.main tr').filter({ hasText: /48:8c:78:8a:e4:79/i });
  await (await openDeviceDrawer(page, devRow)).getByRole('button', { name: 'Block Internet' }).click();
  await clickIfShown(askDialog(page).getByRole('button', { name: /Block|Apply|Confirm/ }), 6000);
  if (await page.locator('[role="dialog"][aria-labelledby="ca-title"]').waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)) await keepChanges(page, 120_000);
  await page.waitForTimeout(3000);

  expect(blockRules(), 'a firewall rule for the MAC').not.toBe('');
  proof('F3', 'Block writes one rule for the device');
  expect(uciChanges(GW)).toBe('');
  expect(sh(GW, 'nft list ruleset').toLowerCase(), 'live nft match on the MAC').toContain('48:8c:78:8a:e4:79');
  expect(await waitFor(() => !viaR1Works(), 20_000, 3000), 'blocked device cannot get out through R1').toBe(true);
  proof('F3', 'its traffic to the internet stops, the LAN goes on');
  await page.reload();
  await signIn(page, GW);
  await openRoute(page, 'devices');
  const unblock = (await openDeviceDrawer(page, devRow)).getByRole('button', { name: 'Unblock Internet' });
  await expect(unblock, 'UI shows it blocked after reload').toBeVisible();
  proof('F3', 'a reload shows it as blocked');

  await unblock.click();
  await clickIfShown(askDialog(page).getByRole('button', { name: /Unblock|Apply|Confirm/ }), 6000);
  if (await page.locator('[role="dialog"][aria-labelledby="ca-title"]').waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)) await keepChanges(page, 120_000);
  await page.waitForTimeout(3000);
  expect(sh(GW, 'nft list ruleset').toLowerCase()).not.toContain('48:8c:78:8a:e4:79');
  expect(await waitFor(() => viaR1Works(), 20_000, 3000), 'unblocked device gets out again').toBe(true);
  expect(blockRules(), 'as at the start').toBe('');
  proof('F3', 'Unblock lets it out and the settings are as before');
});

// F3b, for a lab where R2 is in the mesh: the laptop's cable address is blocked and unblocked from Devices
// (its own internet is on Wi-Fi, and R1's LAN side is not forwarding, so nothing here is cut off). Then R2
// gets the very same rule, as if it had been blocked before it joined: real traffic stops, Devices still
// lists it, and Unblock there lets it out again.
test('@mutate @s0w F3b Block internet: a device from Devices; a mesh router blocked before it joined can be unblocked', async ({ page }) => {
  test.skip(ON_AP || !gwHasAdoptedAp(), 'needs the Gateway with R2 adopted');
  test.setTimeout(420_000);
  const R2_MAC = '48:8C:78:8A:E4:79';
  const pcMac = execFileSync('sh', ['-c', `cat /sys/class/net/$(ip -o route get ${GW} | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p')/address`], { encoding: 'utf8' }).trim().toUpperCase();
  const start = sh(GW, 'uci export firewall');
  const rules = (mac: string) => sh(GW, `uci show firewall | grep -i "src_mac='${mac}'" || true`);
  const live = (mac: string) => sh(GW, 'nft list ruleset').toUpperCase().includes(mac);
  const row = (mac: string) => page.locator('.main tr').filter({ hasText: new RegExp(mac, 'i') });
  const act = async (mac: string, name: 'Block Internet' | 'Unblock Internet') =>
    (await openDeviceDrawer(page, row(mac))).getByRole('button', { name });
  const settle = async () => {
    await clickIfShown(askDialog(page).getByRole('button', { name: /Block|Apply|Confirm/ }), 6000);
    if (await page.locator('[role="dialog"][aria-labelledby="ca-title"]').waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)) await keepChanges(page, 120_000);
  };
  expect(uciChanges(GW)).toBe('');
  expect(rules(pcMac) + rules(R2_MAC), 'precondition: neither is blocked').toBe('');
  expect(viaR1Works(), 'baseline: R2 reaches 1.0.0.1 through R1').toBe(true);
  try {
    await signIn(page, GW);
    await openRoute(page, 'devices');
    await expect(row(pcMac)).toBeVisible({ timeout: 30_000 });
    await expect(row(R2_MAC), 'a mesh router that is not blocked is not a device').toHaveCount(0);
    await (await act(pcMac, 'Block Internet')).click();
    await settle();
    expect(await waitFor(() => rules(pcMac) !== '' && live(pcMac), 30_000, 2000), 'rule saved and live in nft').toBe(true);
    expect(uciChanges(GW)).toBe('');
    const sec = rules(pcMac).match(/firewall\.([^.]+)\.src_mac/)![1]!;
    const opt = (o: string) => sh(GW, `uci -q get firewall.${sec}.${o}`);
    const same = { src: opt('src'), dest: opt('dest'), proto: opt('proto'), target: opt('target'), enabled: opt('enabled') };
    console.log(`F3b rule Flux wrote: ${JSON.stringify(same)}`);
    await page.reload();
    await signIn(page, GW, 'devices');
    await expect(await act(pcMac, 'Unblock Internet'), 'shown as blocked after a reload').toBeVisible({ timeout: 30_000 });
    await (await act(pcMac, 'Unblock Internet')).click();
    await settle();
    expect(await waitFor(() => rules(pcMac) === '' && !live(pcMac), 30_000, 2000), 'unblocked: rule gone').toBe(true);
    expect(sh(GW, 'uci export firewall'), 'firewall byte-exact').toBe(start);

    sh(GW, `s=$(uci add firewall rule); uci set firewall.$s.name='Block: Adopted-AP'; uci set firewall.$s.src_mac='${R2_MAC}'; ${Object.entries(same).map(([k, v]) => `uci set firewall.$s.${k}='${v}'`).join('; ')}; uci commit firewall; fw4 reload >/dev/null 2>&1; true`);
    expect(await waitFor(() => !viaR1Works(), 20_000, 3000), 'the rule Flux writes stops real traffic').toBe(true);
    proof('F3b', 'Block stops its own traffic to the internet');
    await page.reload();
    await signIn(page, GW, 'devices');
    await expect(await act(R2_MAC, 'Unblock Internet'), 'still listed, as blocked').toBeVisible({ timeout: 30_000 });
    await (await act(R2_MAC, 'Unblock Internet')).click();
    await settle();
    expect(await waitFor(() => rules(R2_MAC) === '' && viaR1Works(), 40_000, 3000), 'unblocked: traffic flows again').toBe(true);
    proof('F3b', 'a mesh router of the list can be unblocked if it was blocked before it joined');
    proof('F3b', 'Unblock lets it out');
    await expect(row(R2_MAC), 'and it is no longer listed').toHaveCount(0, { timeout: 30_000 });
  } finally {
    if (sh(GW, 'uci export firewall') !== start) {
      console.log('F3b: putting the firewall back');
      restoreFirewall(GW, start);
    }
  }
  expect(sh(GW, 'uci export firewall'), 'firewall byte-exact').toBe(start);
  proof('F3b', 'settings as before');
  expect(uciChanges(GW)).toBe('');
});
