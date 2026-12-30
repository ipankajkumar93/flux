// Security & Firewall on the Gateway (R1), each verified in UCI, in the live nftables ruleset and with
// real traffic, then put back byte-exact:
// F2 Traffic rule: block ICMP from R2 (lan) to the internet (wan) → R2's ping through R1 fails, the
//    router itself still pings; Disable → passes again; Edit (rename) → UCI follows; Delete → gone.
// F4 DMZ → R2: R1's upstream address answers with R2's web page from outside (the laptop's Wi-Fi on
//    the upstream network); Turn off → closed again. Exposure lasts under a minute; a finally turns it off.
// HIL_COLUMN=monitored re-runs both on R2 (F2-MON / F4-MON; tests/hil/lib/dut.ts) with R1 as the lan host
// (rule source / DMZ target). R2 is a Wired AP: its wan zone has no live device (wan/wan6 disabled) and no
// traffic is routed through R2 (it bridges; its own uplink is lan via R1). So on R2 these rows check what is
// real there: what Flux writes (uci), that fw4 loaded it (nft list ruleset on R2), that R2 itself stays online
// and reachable (SSH + Flux), and that firewall is byte-exact after; no claim about routed or internet-side
// traffic (that needs a wan). Adopted: the pages are Managed by Gateway (skipped).
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { GW, AP, sh, trySh, uciChanges, ubus, waitFor, shIn } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, PEER, ON_AP, rowId, expectColumn } from './lib/dut';
import {
  skipAdopted,
  expectDutReachable,
  expectFw4Loaded,
  restoreFirewall,
  keepIfReachable,
  awaitDutBack
} from './lib/fwcol';
import { proof } from './lib/proof';

skipAdopted();
test.beforeAll(expectColumn);
test.describe.configure({ mode: 'serial' });
const main = (page: Page) => page.locator('.main');
/** The lan host the rows name: R2 behind the Gateway; R1 on an AP's lan. */
const HOST = PEER;
const NAME = ON_AP ? 'HIL-F2 block R1 ping' : 'HIL-F2 block R2 ping';
const NAME2 = 'HIL-F2 renamed';

/** R2 pings 1.0.0.1 through R1 (runtime-only host route on R2; R2 has no default route as an AP). */
const r2PingsOut = () =>
  /[1-9] packets received/.test(
    trySh(
      AP,
      `ip route replace 1.0.0.1/32 via ${GW} dev br-lan; ping -c2 -W2 1.0.0.1; ip route del 1.0.0.1/32 via ${GW} dev br-lan`,
      20_000
    ) ?? ''
  );
const ruleSec = (name: string) =>
  sh(DUT, `uci show firewall | sed -n "s/^firewall\\.\\([^.]*\\)\\.name='${name}'$/\\1/p"`).trim();
const nftHas = (needle: string) => sh(DUT, 'nft list ruleset 2>/dev/null').includes(needle);

let fw0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  expectFw4Loaded();
  fw0 = sh(DUT, 'uci export firewall');
});
test.afterAll(async () => {
  await awaitDutBack();
  if (!ON_AP) trySh(AP, `ip route del 1.0.0.1/32 via ${GW} dev br-lan 2>/dev/null; true`);
  if (sh(DUT, 'uci export firewall') !== fw0) {
    console.log('F afterAll: firewall differs; re-importing the start state');
    if (ON_AP) restoreFirewall(DUT, fw0);
    else shIn(GW, 'uci import firewall && uci commit firewall && fw4 reload', fw0);
  }
});

/** Firewall saves apply under rollback; Keep only if the dialog shows (some confirm by themselves). */
async function settle(page: Page) {
  if (
    await page
      .locator('[role="dialog"][aria-labelledby="ca-title"]')
      .waitFor({ state: 'visible', timeout: 15_000 })
      .then(
        () => true,
        () => false
      )
  )
    await keepIfReachable(page, 180_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
  expectDutReachable('firewall change kept');
}
function ruleRow(page: Page, name: string) {
  return main(page).locator('tr').filter({ hasText: name }).first();
}

test(`@mutate @f ${rowId('F2')} Traffic rule: block R2 ICMP lan→wan; nft drop; R2 ping fails, router still pings; Disable / Edit / Delete`, async ({
  page
}) => {
  test.setTimeout(600_000);
  // Routed-traffic effect only on the Gateway (an AP routes nothing lan→wan: its wan has no device).
  if (!ON_AP) expect(r2PingsOut(), 'R2 pings out through R1 before').toBe(true);
  await signIn(page, DUT);
  await openRoute(page, 'firewall-offload');
  await main(page)
    .getByRole('button', { name: /Add rule/ })
    .click();
  await main(page).getByRole('textbox', { name: 'Rule name', exact: true }).fill(NAME);
  await main(page).getByRole('combobox', { name: 'From zone', exact: true }).selectOption('lan');
  await main(page).getByRole('combobox', { name: 'To zone', exact: true }).selectOption('wan');
  await main(page).getByRole('combobox', { name: 'Protocol', exact: true }).selectOption('icmp');
  await main(page).getByRole('combobox', { name: 'Action', exact: true }).selectOption('DROP');
  await main(page).getByRole('textbox', { name: 'Source IP or CIDR', exact: true }).fill(HOST);
  await main(page)
    .locator('tr')
    .filter({ has: page.getByRole('textbox', { name: 'Rule name', exact: true }) })
    .getByRole('button', { name: 'Save' })
    .click();
  await settle(page);

  const sec = ruleSec(NAME);
  expect(sec, 'UCI rule').not.toBe('');
  const opt = (o: string) => (trySh(DUT, `uci -q get firewall.${sec}.${o}`) ?? '').trim();
  expect([opt('src'), opt('dest'), opt('proto'), opt('target'), opt('src_ip')]).toEqual([
    'lan',
    'wan',
    'icmp',
    'DROP',
    HOST
  ]);
  expect(await waitFor(() => nftHas(`!fw4: ${NAME}`), 30_000), 'nft rule with its comment').toBe(true);
  console.log(`${rowId('F2')} nft:`, sh(DUT, `nft list ruleset | grep -F '${NAME}'`).trim());
  proof(rowId('F2'), 'the rule is in the settings and in the live rules');
  if (!ON_AP) expect(await waitFor(() => !r2PingsOut(), 30_000, 5000), 'R2 ping through R1 dropped').toBe(true);
  expect(
    sh(DUT, 'ping -c2 -W2 1.0.0.1 >/dev/null 2>&1 && echo ok || echo no').trim(),
    'the router itself still pings'
  ).toBe('ok');
  if (ON_AP) proof('F2-MON', 'the access point itself still pings outside');
  else proof('F2', 'ping of the LAN device through the router stops, the router itself still pings');

  // Disable → rule off in UCI and nft, R2 passes again.
  await ruleRow(page, NAME).getByRole('button', { name: 'Disable' }).click();
  await settle(page);
  expect(opt('enabled')).toBe('0');
  expect(await waitFor(() => !nftHas(`!fw4: ${NAME}`), 30_000), 'gone from nft').toBe(true);
  if (!ON_AP) expect(await waitFor(() => r2PingsOut(), 30_000, 5000), 'R2 pings out again').toBe(true);
  if (ON_AP) proof('F2-MON', 'Disable takes it out of the live rules');
  else proof('F2', 'Disable: it goes through again');

  // Edit → rename lands in UCI.
  await ruleRow(page, NAME).getByRole('button', { name: 'Edit' }).click();
  await main(page).getByRole('textbox', { name: 'Rule name', exact: true }).fill(NAME2);
  await main(page)
    .locator('tr')
    .filter({ has: page.getByRole('textbox', { name: 'Rule name', exact: true }) })
    .getByRole('button', { name: 'Save' })
    .click();
  await settle(page);
  expect(opt('name')).toBe(NAME2);
  expect(ruleSec(NAME2), 'the same section').toBe(sec);
  proof(rowId('F2'), 'Edit changes the same rule');

  // Delete (confirm) → firewall byte-exact as before.
  await main(page)
    .getByRole('button', { name: `Delete rule ${NAME2}` })
    .first()
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete rule' }).click();
  await settle(page);
  expect(ruleSec(NAME2), 'section gone').toBe('');
  expect(sh(DUT, 'uci export firewall'), 'firewall byte-exact as before').toBe(fw0);
  expect(nftHas('HIL-F2'), 'nothing in the live rules').toBe(false);
  proof(rowId('F2'), 'Delete leaves nothing');
});

const laptopWifiIp = () =>
  execFileSync('sh', ['-c', "ip -4 -o addr show wlp4s0 | awk '{print $4}' | cut -d/ -f1"], { encoding: 'utf8' }).trim();
function wanIp(): string {
  const d = ubus<{
    interface: { up: boolean; route?: { target: string; mask: number }[]; 'ipv4-address'?: { address: string }[] }[];
  }>(GW, 'network.interface', 'dump');
  return d.interface.find((i) => i.up && i.route?.some((r) => r.target === '0.0.0.0' && r.mask === 0))![
    'ipv4-address'
  ]![0]!.address;
}
/** Body the laptop's Wi-Fi (outside, on R1's upstream network) gets from R1's upstream address. */
/** HTTPS (R2's uhttpd redirects plain HTTP), self-signed lab certificates accepted. */
const fromOutside = (port: number, path = '/') =>
  execFileSync('sh', ['-c', `curl -sk -m 6 --interface wlp4s0 https://${wanIp()}:${port}${path} || true`], {
    encoding: 'utf8'
  });

test(`@mutate @f ${rowId('F4')} DMZ → R2: R1 upstream address serves R2 from outside; Turn off closes it; firewall byte-exact`, async ({
  page
}) => {
  test.setTimeout(400_000);
  // AP: no outside client (R2's wan has no device): skip the laptop route, marker file and the curl.
  const lap = ON_AP ? '' : laptopWifiIp();
  test.skip(!ON_AP && !lap, 'needs the laptop Wi-Fi on the upstream network');
  // An access point is refused as DMZ target (HW-67), so the exposed device is an extra address on R2.
  const HOST = '192.168.1.222';
  const MARK = `hil-f4-${Date.now().toString(36)}`;
  const dstnat = () => sh(DUT, 'nft list chain inet fw4 dstnat_wan 2>/dev/null; true');
  /** Gateway: as before (any mention of R2). AP: the exact DNAT target, so 192.168.1.1 never matches .10. */
  const dnatToHost = (r: string) =>
    ON_AP ? new RegExp(`dnat ip to ${HOST.replace(/\./g, '\\.')}(?![0-9])`).test(r) : r.includes(HOST);
  if (!ON_AP) {
    sh(AP, `echo ${MARK} > /www/hil-f4.txt`); // only R2 has it: proves who answers
    sh(AP, `ip route replace ${lap}/32 via ${GW} dev br-lan`); // R2's replies return through R1 (lab wiring)
  } else {
    expect(dnatToHost(dstnat()), 'no DNAT to R1 before').toBe(false);
  }
  try {
    await signIn(page, DUT);
    await openRoute(page, 'dmz');
    const ipField = main(page).getByRole('textbox', { name: 'Exposed IP' });
    await ipField.fill(HOST);
    await main(page).getByRole('button', { name: 'Enable DMZ' }).click();
    await settle(page);
    await expect(main(page)).toContainText('DMZ Active', { timeout: 30_000 });
    const redir = sh(DUT, `uci show firewall | grep -E "=redirect|dest_ip='${HOST}'"`);
    console.log(`${rowId('F4')} UCI:`, redir.replace(/\n/g, ' | '));
    expect(redir).toContain(`dest_ip='${HOST}'`);
    if (ON_AP) {
      // What Flux writes on an AP: the same redirect as on the Gateway (src = the wan zone, even with no device).
      const opt = (o: string) => (trySh(DUT, `uci -q get firewall.dmz.${o}`) ?? '').trim();
      expect(
        [opt('name'), opt('src'), opt('dest'), opt('proto'), opt('target'), opt('dest_ip')],
        'firewall.dmz'
      ).toEqual(['DMZ', 'wan', 'lan', 'all', 'DNAT', HOST]);
    }
    expect(await waitFor(() => dnatToHost(dstnat()), 30_000), `nft dstnat_wan sends to ${HOST}`).toBe(true);
    console.log(
      `${rowId('F4')} nft:`,
      dstnat()
        .split('\n')
        .filter((l) => l.includes(HOST))
        .join(' | ')
        .trim()
    );
    proof(rowId('F4'), 'on: the live rule sends everything to the device');
    await page.reload();
    await openRoute(page, 'dmz');
    await expect(main(page)).toContainText('DMZ Active', { timeout: 30_000 });
    await expect(main(page)).toContainText(HOST);
    proof(rowId('F4'), 'a reload shows the device');
    if (ON_AP) {
      expectDutReachable('DMZ on');
      expect(
        sh(DUT, 'ping -c 3 -W 2 1.1.1.1 >/dev/null 2>&1 && echo ok || echo no'),
        'the access point is online'
      ).toBe('ok');
      proof('F4-MON', 'the access point stays reachable and online');
    }
    if (!ON_AP) {
      // Only now: while R2 answers at HOST, the Gateway knows HOST as an access point and refuses it as DMZ host.
      sh(AP, `ip addr replace ${HOST}/32 dev br-lan`);
      expect(
        await waitFor(() => fromOutside(443, '/hil-f4.txt').includes(MARK), 30_000, 3000),
        'R2 answers from outside'
      ).toBe(true);
      proof('F4', 'the outside client gets the page of the device');
    }

    await main(page).getByRole('button', { name: 'Turn off DMZ' }).click();
    await settle(page);
    await expect(main(page)).toContainText('Off (Protected)', { timeout: 30_000 });
    if (!ON_AP)
      expect(
        await waitFor(() => !fromOutside(443, '/hil-f4.txt').includes(MARK), 30_000, 3000),
        'closed from outside again'
      ).toBe(true);
  } finally {
    if (sh(DUT, 'uci export firewall') !== fw0) {
      console.log('F4 finally: firewall differs; re-importing the start state');
      if (ON_AP) restoreFirewall(DUT, fw0);
      else shIn(GW, 'uci import firewall && uci commit firewall && fw4 reload', fw0);
    }
    if (!ON_AP)
      trySh(
        AP,
        `ip route del ${lap}/32 via ${GW} dev br-lan; ip addr del ${HOST}/32 dev br-lan; rm -f /www/hil-f4.txt; true`
      );
  }
  expect(await waitFor(() => !dnatToHost(dstnat()), 30_000), 'dnat gone').toBe(true);
  expect(sh(DUT, 'uci export firewall'), 'firewall byte-exact as before').toBe(fw0);
  if (ON_AP) expect(uciChanges(DUT), 'nothing staged').toBe('');
  expectDutReachable('DMZ off');
  if (ON_AP) proof('F4-MON', 'off: gone from the live rules, settings as before');
  else proof('F4', 'off: closed from outside, settings as before');
});
