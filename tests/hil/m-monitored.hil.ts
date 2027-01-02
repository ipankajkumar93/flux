// M1-M3 Gateway + Monitored AP: R2 is watched by R1 but keeps its own config. Joining, monitored
// browsing/writes, and leaving must not change R2's network/DHCP/firewall/Wi-Fi.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  GW,
  AP,
  sh,
  uciGet,
  uciChanges,
  waitFor,
  configSnapshot,
  changedConfigs,
  runningAps,
  reachable,
  trySh,
  NTP_BEFORE,
  ntpOf
} from './lib/router';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { sweepRoutes } from './lib/sweep';
import { GATEWAY_ONLY_PAGES } from '../../src/lib/nav';
import { signIn, openRoute, clickIfShown, keepChanges, pickTab, toasts, useGatewayPassword } from './lib/ui';
import { uciFlat, diffFlat, printDiff } from './lib/diff';
import { proofAs } from './lib/proofAs';

test.describe.configure({ mode: 'serial' });
// M2-W renames R2's 2.4 GHz SSID: it puts R2's wireless back byte-exact itself; this is the fallback when
// it failed half-way, so a later S3 / S3-AP pre-Adopt byte-exact check is not broken by a test SSID.
let m2wWireless = '';
const restoreM2wWireless = () => {
  if (!m2wWireless || sh(AP, 'uci export wireless') === m2wWireless) return;
  console.log('M2-W: restoring R2 wireless byte-exact');
  sh(AP, `uci import wireless <<'EOF'\n${m2wWireless}\nEOF\nuci commit wireless; wifi reload; true`, 120_000);
};
test.afterAll(() => {
  cleanupProbe(GW);
  restoreM2wWireless();
});
const OWN = ['network', 'dhcp', 'firewall', 'wireless'];
const own = (ip: string) => uciFlat(ip, OWN);
let apBefore: Map<string, string>;

test('@mutate @m1 M1 Ready to add -> Monitored AP: R2 joins as monitor, its own config untouched', async ({ page }) => {
  test.setTimeout(420_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  expect(uciChanges(AP)).toBe('');
  apBefore = own(AP);
  // HW-11: R2's own NTP setup before joining; M3 requires it back after Stop monitoring.
  writeFileSync(NTP_BEFORE, JSON.stringify(ntpOf(AP)));
  const gw0 = uciFlat(GW);
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  const main = page.locator('.main');
  await page.locator('.ra-card').getByRole('button', { name: /^Add / }).first().click({ timeout: 30_000 });
  await main.getByRole('button', { name: 'Monitored AP', exact: true }).click();
  await main.getByPlaceholder(/Root password/).fill('');
  await main.getByRole('button', { name: 'Add', exact: true }).last().click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /added|monitor|adopt/i })
      .first()
  ).toBeVisible({ timeout: 120_000 });
  console.log('M1 toasts:', (await page.locator('.toast').allInnerTexts()).join(' | '));
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.mode') === 'monitor', 90_000, 3000)).toBe(true);
  await page.waitForTimeout(15_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('agent');
  expect(uciGet(AP, 'flux.mesh.gateway_ip')).toBe(GW);
  proofAs('M1', "role Monitored and the Gateway's address are set", 'Monitored AP');
  const d = diffFlat(apBefore, own(AP));
  printDiff('R2 own config after monitor join', d);
  // HW-8: only a radio with no country gets the Gateway's; one the owner set is never changed.
  const filled = [...apBefore.keys()]
    .filter((k) => /^wireless\.[^.]+$/.test(k) && apBefore.get(k) === 'wifi-device')
    .map((k) => k.slice('wireless.'.length))
    .filter((r) => !apBefore.has(`wireless.${r}.country`))
    .map((r) => `wireless.${r}.country='${uciGet(GW, 'wireless.radio1.country')}'`);
  expect(d, 'Monitored AP keeps network/dhcp/firewall/wireless (only a missing country is filled)').toEqual({
    added: filled,
    removed: [],
    changed: []
  });
  proofAs('M1', 'its own settings are unchanged except a missing Wi-Fi country', 'Monitored AP');
  printDiff('R1 after monitor join', diffFlat(gw0, uciFlat(GW)));
  expect(uciChanges(AP)).toBe('');
  expect(uciChanges(GW)).toBe('');
  // The Gateway lists it as Monitored.
  await openRoute(page, 'beacons');
  await expect(page.locator('.main').locator('tr, .node-card').filter({ hasText: AP }).first()).toContainText(
    'Monitored AP',
    { timeout: 30_000 }
  );
  proofAs('M1', 'the Gateway lists it as Monitored AP', 'Monitored AP');
});

test('@m2 M2 Monitored AP: every route on R2 opens clean, is its own router (no Managed by Gateway), browsing writes nothing', async ({
  page
}) => {
  test.setTimeout(900_000);
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('monitor');
  const before = configSnapshot(AP);
  await signIn(page, AP);
  const { problems, text } = await sweepRoutes(page);
  for (const id of Object.keys(GATEWAY_ONLY_PAGES)) {
    if (text[id]?.includes('Managed by Gateway')) problems.push(`#${id}: a Monitored AP says "Managed by Gateway"`);
  }
  expect(uciChanges(AP)).toBe('');
  expect(changedConfigs(before, configSnapshot(AP))).toEqual([]);
  expect(problems).toEqual([]);
  proofAs('M2', 'every page opens on the Monitored AP without errors', 'Monitored AP');
  proofAs('M2', 'no page says that it is managed by the Gateway', 'Monitored AP');
  proofAs('M2', 'looking at every page writes nothing on the access point', 'Monitored AP');
});

test('@m2 M2-GW Gateway signs in to the Monitored AP from Beacons > Manage and shows its live state', async ({
  page
}) => {
  test.setTimeout(300_000);
  const before = configSnapshot(AP);
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  // Desktop shows a table row, mobile a card: use whichever is rendered.
  const row = page.locator('.main').locator(':is(tr, .mcard):visible').filter({ hasText: AP }).first();
  await expect(row).toContainText('Monitored AP', { timeout: 30_000 });
  await row.getByRole('button', { name: 'Manage' }).click();
  expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
  await page.waitForTimeout(8000);
  writeFileSync('tests/hil/.results/aria/m2-manage.yaml', await page.locator('.main').ariaSnapshot());
  await page.screenshot({ path: 'tests/hil/.results/aria/m2-manage.png', fullPage: true });
  const main = await page.locator('.main').innerText();
  // Live data from R2 itself: its hostname/firmware and its own SSIDs (not the Gateway's profile).
  const apSsids = sh(AP, 'uci show wireless | sed -n "s/^wireless\\.[^.]*\\.ssid=\'\\(.*\\)\'$/\\1/p"')
    .split('\n')
    .filter(Boolean);
  console.log('R2 SSIDs:', apSsids);
  expect(main).toContain(JSON.parse(sh(AP, 'ubus call system board')).release.version);
  expect(main).not.toMatch(/Not signed in/);
  const tab = page.locator('.main').getByRole('tablist', { name: 'Beacon management tabs' });
  await expect(tab.getByRole('tab', { name: 'LAN & WAN' }), 'the tabs of a Monitored AP').toBeVisible();
  for (const port of sh(AP, 'ls /sys/class/net | grep -E "^(lan|wan)"').split('\n')) {
    const title = port.startsWith('wan') ? 'WAN' : port.replace(/^lan(\d+)$/, 'LAN $1');
    const linked = sh(AP, `cat /sys/class/net/${port}/carrier 2>/dev/null || echo 0`) === '1';
    await expect(
      page
        .locator('.main')
        .getByRole('button', { name: new RegExp(`^${title}: ${linked ? 'Connected' : 'Disconnected'}`) })
    ).toHaveCount(1);
  }
  proofAs('M2-GW', 'firmware, ports and role shown are its own', 'Monitored AP');
  expect(changedConfigs(before, configSnapshot(AP)), 'opening Manage writes nothing on R2').toEqual([]);
  proofAs('M2-GW', 'opening Manage writes nothing on the access point', 'Monitored AP');
});

test('@mutate @m2 M2-W A write from the Gateway (Manage > Wi-Fi) lands on the Monitored AP only, under rollback', async ({
  page
}) => {
  test.setTimeout(480_000);
  const gw0 = configSnapshot(GW);
  const ap0 = uciFlat(AP, ['wireless']);
  expect(uciChanges(AP), 'R2 starts clean').toBe('');
  m2wWireless = sh(AP, 'uci export wireless');
  const SSID = 'FluxHIL-R2';
  const KEY = 'qv7Rk2mW#z9pLx4';
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  await page.locator('.main tr').filter({ hasText: AP }).getByRole('button', { name: 'Manage' }).click();
  expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
  const main = page.locator('.main');
  await pickTab(main, 'Wi-Fi').click();
  await pickTab(main, '2.4 GHz').click();
  await main.getByRole('checkbox', { name: 'Enable this SSID' }).check({ force: true });
  await main.getByRole('textbox', { name: /^Network name \(SSID\)/ }).fill(SSID);
  await main.getByRole('combobox', { name: /^Security/ }).selectOption({ label: 'WPA2 / WPA3 Mixed · Recommended' });
  await main
    .getByLabel(/password|key/i)
    .and(page.locator('input'))
    .first()
    .fill(KEY); // not the "Show password" button
  await main.getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }));
  await keepChanges(page, 150_000);

  printDiff('R2 wireless after the Gateway-made change', diffFlat(ap0, uciFlat(AP, ['wireless'])));
  expect(uciGet(AP, 'wireless.default_radio0.ssid')).toBe(SSID);
  expect(uciGet(AP, 'wireless.default_radio0.encryption')).toBe('sae-mixed');
  expect(uciChanges(AP)).toBe('');
  expect(await waitFor(() => runningAps(AP).includes(SSID), 90_000), 'R2 hostapd runs it').toBe(true);
  proofAs('M2-W', 'a Wi-Fi change from the Gateway is written and on air on the access point', 'Monitored AP');
  const j = probeWifi(GW, 'phy0', SSID, KEY, 'psk', false, sh(AP, 'cat /sys/class/net/phy0-ap0/address').trim());
  expect(j.joined, j.detail).toBe(true);
  proofAs('M2-W', 'a client joins it with the password', 'Monitored AP');
  expect(changedConfigs(gw0, configSnapshot(GW)), 'the Gateway itself is untouched').toEqual([]);
  proofAs('M2-W', "the Gateway's settings are unchanged", 'Monitored AP');
  expect(uciGet(AP, 'flux.mesh.mode'), 'still Monitored').toBe('monitor');
  // Another name, then Revert now: the network just kept is back.
  await expect(main.locator('#ap-ssid')).toHaveValue(SSID, { timeout: 60_000 });
  await main.locator('#ap-ssid').fill('FluxHIL-R2-no');
  await main.getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  expect(await waitFor(() => runningAps(AP).includes('FluxHIL-R2-no'), 90_000), 'the other name is on air').toBe(true);
  await page.getByRole('button', { name: 'Revert now' }).click({ timeout: 60_000 });
  expect(
    await waitFor(() => !runningAps(AP).includes('FluxHIL-R2-no') && runningAps(AP).includes(SSID), 150_000),
    'the old network is on air again'
  ).toBe(true);
  expect(uciGet(AP, 'wireless.default_radio0.ssid')).toBe(SSID);
  expect(await waitFor(() => uciChanges(AP) === '', 60_000), 'nothing staged').toBe(true);
  proofAs('M2-W', 'Revert brings the old network back', 'Monitored AP');
  // R2's own Wi-Fi is never left changed: back byte-exact (test-side, over ssh), still Monitored.
  restoreM2wWireless();
  expect(sh(AP, 'uci export wireless'), 'R2 wireless byte-exact').toBe(m2wWireless);
  expect(uciChanges(AP), 'nothing staged on R2').toBe('');
  if (!m2wWireless.includes(`'${SSID}'`))
    expect(await waitFor(() => !runningAps(AP).includes(SSID), 90_000), `${SSID} no longer on air`).toBe(true);
  expect(uciGet(AP, 'flux.mesh.mode'), 'still Monitored after the restore').toBe('monitor');
});

// S-41: the Gateway changes the Monitored AP's own address. Flux must follow it there to keep the change.
test('@mutate @m2 M2-IP Router address changed from the Gateway (Manage > LAN & WAN): refused when unusable, reverted, kept, moved back', async ({
  page
}) => {
  test.setTimeout(900_000);
  const NEW_IP = '192.168.1.5';
  execFileSync('ssh-keygen', ['-R', NEW_IP, '-f', 'tests/hil/.results/known_hosts'], { stdio: 'ignore' });
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('monitor');
  expect(uciChanges(AP), 'R2 starts clean').toBe('');
  expect(reachable(NEW_IP), 'the test address is free').toBe(false);
  const network0 = sh(AP, 'uci export network');
  const gw0 = configSnapshot(GW);
  const main = page.locator('.main');
  const addr = main.getByRole('textbox', { name: 'Router address' });
  const apply = main.getByRole('button', { name: 'Apply', exact: true }).first();
  const move = async (from: string, to: string) => {
    await expect(addr).toHaveValue(from, { timeout: 60_000 });
    await addr.fill(to);
    await apply.click();
    const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
    const said = new Set<string>();
    await expect(async () => {
      for (const t of await toasts(page)) said.add(t);
      expect(
        await dlg.isVisible(),
        `Keep/Revert dialog for ${from} -> ${to}; Flux said: ${[...said].join(' | ')}`
      ).toBe(true);
    }).toPass({ timeout: 60_000, intervals: [500] });
  };
  /** The Gateway shows R2 once, online and Monitored, at `ip`. */
  const listedAt = (ip: string) =>
    waitFor(
      () => {
        const nodes = (
          JSON.parse(sh(GW, "ubus call flux.mesh nodes '{}'")) as {
            nodes: { ip: string; online: boolean; mode: string; self: boolean }[];
          }
        ).nodes;
        const others = nodes.filter((n) => !n.self);
        return others.length === 1 && others[0]!.ip === ip && others[0]!.online && others[0]!.mode === 'monitor';
      },
      60_000,
      5000
    );
  try {
    await signIn(page, GW);
    await openRoute(page, 'beacons');
    await main.locator('tr').filter({ hasText: AP }).getByRole('button', { name: 'Manage' }).click();
    expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
    await pickTab(main, 'LAN & WAN').click();

    for (const [bad, why] of [
      [GW, /address of the Gateway/],
      ['10.77.0.2', /network of the Gateway/]
    ] as const) {
      await expect(addr).toBeVisible({ timeout: 60_000 });
      await addr.fill(bad);
      await apply.click();
      await expect(page.locator('.toast').filter({ hasText: why }).first()).toBeVisible({ timeout: 30_000 });
      await addr.fill(AP);
    }
    expect(uciChanges(AP), 'a refused address stages nothing').toBe('');
    await main.locator('#ap-lan-mask').fill('255.0.255.0');
    await apply.click();
    await expect(page.locator('.toast').filter({ hasText: 'Enter a valid subnet mask' }).first()).toBeVisible({
      timeout: 30_000
    });
    expect(uciChanges(AP), 'a refused mask stages nothing').toBe('');
    proofAs('M2-IP', "the Gateway's own address and one outside its network are refused with a reason", 'Monitored AP');
    proofAs(
      'BCN-17',
      "the Gateway's own address, an address outside its network and a wrong mask are refused with the reason",
      'Gateway',
      'Monitored AP'
    );
    // The page still holds the refused mask: load the tab again.
    await pickTab(main, 'Overview').click();
    await pickTab(main, 'LAN & WAN').click();

    await move(AP, NEW_IP);
    const revert = page.getByRole('button', { name: 'Revert now' });
    await expect(revert).toBeVisible({ timeout: 60_000 });
    expect(await waitFor(() => reachable(NEW_IP), 60_000, 2000), 'R2 moved').toBe(true);
    await revert.click();
    expect(await waitFor(() => reachable(AP), 120_000, 3000), 'R2 back after Revert').toBe(true);
    expect(sh(AP, 'uci export network'), 'network byte-exact after Revert').toBe(network0);
    proofAs('M2-IP', 'Revert keeps the old address', 'Monitored AP');
    proofAs('BCN-17', 'Revert keeps the old address', 'Gateway', 'Monitored AP');

    await pickTab(main, 'LAN & WAN').click();
    await move(AP, NEW_IP);
    await keepChanges(page, 150_000);
    expect(await waitFor(() => reachable(NEW_IP), 60_000, 3000), 'R2 answers at the new address').toBe(true);
    expect(uciGet(NEW_IP, 'network.lan.ipaddr').split('/')[0]).toBe(NEW_IP);
    await page.waitForTimeout(115_000); // longer than the router's own rollback timer
    expect(reachable(NEW_IP), 'still there after the rollback window').toBe(true);
    expect(reachable(AP), 'old address gone').toBe(false);
    expect(await listedAt(NEW_IP), 'the Gateway lists R2 once, at the new address').toBe(true);
    proofAs('M2-IP', 'after Keep it stays at the new address; the Gateway lists it once and online', 'Monitored AP');
    proofAs('BCN-17', 'the Gateway lists it once', 'Gateway', 'Monitored AP');
    // The page went along: same sign-in, live data from the new address.
    await pickTab(main, 'LAN & WAN').click();
    await expect(addr).toHaveValue(NEW_IP, { timeout: 60_000 });
    await expect(page.locator('form.asi'), 'no new sign-in').toHaveCount(0);
    proofAs(
      'BCN-17',
      'after Keep the access point answers at the new address only and Manage goes on there without a new sign-in',
      'Gateway',
      'Monitored AP'
    );
    await page.screenshot({ path: 'tests/hil/.results/aria/m2-ip-moved.png', fullPage: true });

    await move(NEW_IP, AP);
    await keepChanges(page, 150_000);
    expect(await waitFor(() => reachable(AP), 60_000, 3000), 'R2 back at its address').toBe(true);
    expect(await listedAt(AP), 'the Gateway lists R2 once, back at its address').toBe(true);
    await expect(addr).toHaveValue(AP, { timeout: 60_000 });
  } finally {
    if (!reachable(AP) && reachable(NEW_IP)) {
      console.log('M2-IP: restoring the address over ssh');
      trySh(
        NEW_IP,
        `uci set network.lan.ipaddr='${AP}/24'; uci commit network; (sleep 2; /etc/init.d/network reload) >/dev/null 2>&1 &`
      );
      await waitFor(() => reachable(AP), 120_000, 3000);
    }
  }
  // Flux writes a changed address the way 25.12 does (`list ipaddr` with the prefix, no netmask): same settings.
  const settings = (text: string) =>
    text
      .split('\n')
      .filter((l) => !/option netmask/.test(l))
      .map((l) => l.replace('list ipaddr', 'option ipaddr'))
      .sort();
  const network1 = sh(AP, 'uci export network');
  expect(settings(network1), 'R2 network settings as before').toEqual(settings(network0));
  if (network1 !== network0) sh(AP, `uci import network <<'EOF'\n${network0}\nEOF\nuci commit network`);
  expect(sh(AP, 'uci export network'), 'R2 network file put back').toBe(network0);
  expect(uciChanges(AP)).toBe('');
  expect(uciGet(AP, 'flux.mesh.mode'), 'still Monitored').toBe('monitor');
  expect(changedConfigs(gw0, configSnapshot(GW)), 'the Gateway itself is untouched').toEqual([]);
  proofAs('M2-IP', 'moved back, its network settings are as before; the Gateway is unchanged', 'Monitored AP');
});

test('@mutate @m3 M3 Stop monitoring (Gateway Remove): R2 standalone, its own config exactly as it was', async ({
  page
}) => {
  test.setTimeout(480_000);
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('monitor');
  const ap0 = own(AP);
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  const row = page.locator('.main tr').filter({ hasText: AP });
  await row.getByRole('button', { name: 'Remove' }).click();
  const dlg = page.getByRole('dialog', { name: /Remove/ });
  await expect(
    dlg.getByRole('checkbox', { name: /pre-Adopt backup/ }),
    'no backup restore for a Monitored AP'
  ).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Remove Beacon' }).click();
  // Not signed in in this tab: sign in first (HW-6), then the Remove dialog is back.
  await expect(page.locator('.toast').filter({ hasText: 'Nothing was changed' })).toBeVisible({ timeout: 30_000 });
  expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
  await page
    .getByRole('dialog', { name: /Remove/ })
    .getByRole('button', { name: 'Remove Beacon' })
    .click({ timeout: 30_000 });
  await expect(page.locator('.toast').filter({ hasText: /Removed .* from network/ })).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.role') === 'standalone', 60_000, 3000)).toBe(true);
  await page.waitForTimeout(10_000);
  const d = diffFlat(ap0, own(AP));
  printDiff('R2 own config after stop monitoring', d);
  expect(d).toEqual({ added: [], removed: [], changed: [] });
  proofAs('M3', 'standalone again, its own settings unchanged', 'Monitored AP');
  for (const k of ['mode', 'gateway_ip', 'join_id']) expect(uciGet(AP, `flux.mesh.${k}`)).toBe('');
  // Written by M1 or by the switch to Monitored: without it nothing is known about the time before.
  if (existsSync(NTP_BEFORE)) {
    expect(ntpOf(AP), "NTP back to the router's own setup (HW-11)").toEqual(
      JSON.parse(readFileSync(NTP_BEFORE, 'utf8'))
    );
    proofAs('M3', 'its time servers are its own again', 'Monitored AP');
  }
  expect(sh(AP, 'uci show flux.mesh | grep -c "ntp_" || true').trim(), 'NTP record forgotten').toBe('0');
  const nodes = JSON.parse(sh(GW, `ubus call flux.mesh nodes '{"refresh":true}'`)).nodes as {
    ip: string;
    role: string;
  }[];
  expect(nodes.some((n) => n.ip === AP && n.role === 'agent')).toBe(false);
  expect(uciChanges(AP)).toBe('');
  expect(uciChanges(GW)).toBe('');
  proofAs('M3', 'the Gateway no longer lists it, nothing is staged', 'Monitored AP');
});
