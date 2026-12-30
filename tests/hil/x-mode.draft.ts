// Operation Mode on R2 as a router of its own (standalone round only). Each test makes its own bench (lib/bench.ts) and
// takes it away again; if the test loses R2, R2 puts itself back after 25 minutes.
//  - main router = R1 (its LAN over the cable, or a test network of its own)
//  - a device behind R2 = R1's 2.4 GHz radio joined to R2's test network (lib/station.ts)
//  - the browser asks through R1 (SSH tunnel), so it can follow R2 to every address a switch gives it
import { test, expect, type Page } from '@playwright/test';
import {
  AP_NEW,
  LAN,
  OWN,
  PROXY,
  benchConfigs,
  bootState,
  closeTunnel,
  endBench,
  openTunnel,
  startBench
} from './lib/bench';
import { COLUMN, fw4Loaded } from './lib/dut';
import { proof } from './lib/proof';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  reachable,
  restoreConfigs,
  sh,
  trySh,
  ubus,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { scanFrom } from './lib/autoChannelScript';
import { station, type Station } from './lib/station';
import { netOnAir, netsUp } from './lib/testNets';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { UP, startUpstream } from './lib/upstream';
import { cleanupProbe } from './lib/wifiClient';

test.use({ proxy: { server: PROXY } });
const ROLE = 'Standalone' as const;
const ok = (row: string, what: string) => proof(row, what, ROLE);
const main = (page: Page) => page.locator('.main');
const card = (page: Page, name: string) =>
  main(page)
    .locator('.ap-mode')
    .filter({ has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const dialog = (page: Page) => page.locator('[role="dialog"][aria-labelledby="ca-title"]');
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Everything the page says right now, outside its form. */
const said = async (page: Page) =>
  (
    await page
      .locator('.toast, [role="dialog"], .main .notice, .main [role="alert"], .main .u-c-crit-text')
      .allInnerTexts()
  )
    .join(' | ')
    .replace(/\s+/g, ' ');

let gw0: Record<string, string> | undefined;
let who: Station | undefined;
test.beforeAll(async () => {
  test.skip(COLUMN !== 'gw', 'R2 is standalone here, not an access point of the mesh');
  expect(uciGet(AP, 'flux.mesh.role') || 'standalone', 'R2 must be standalone (standalone round)').toBe('standalone');
  await openTunnel();
});
test.afterAll(() => closeTunnel());
test.beforeEach(() => {
  expect(uciChanges(GW), 'R1 starts clean').toBe('');
  gw0 = configSnapshot(GW);
});
test.afterEach(async () => {
  await who?.leave();
  who = undefined;
  cleanupProbe(GW);
  trySh(
    GW,
    'nft delete table inet hil_portal 2>/dev/null; nft delete table inet hil_seen 2>/dev/null; [ -e /tmp/hilweb.pid ] && kill $(cat /tmp/hilweb.pid); rm -rf /tmp/hilweb /tmp/hilweb.pid; true'
  );
  try {
    await endBench();
  } finally {
    if (gw0) {
      const back = restoreConfigs(GW, gw0);
      if (back.includes('network')) sh(GW, '/etc/init.d/network reload; ip link del br-hilmain 2>/dev/null; true');
      expect(changedConfigs(gw0, configSnapshot(GW)), 'R1 as before').toEqual([]);
    }
  }
});

async function openMode(page: Page, at: string, name?: 'Gateway' | 'Wired Access Point' | 'Wireless AP / Bridge') {
  await signIn(page, at);
  await openRoute(page, 'operation-mode');
  await expect(main(page).locator('.ap-mode').first()).toBeVisible({ timeout: 60_000 });
  if (name) await card(page, name).click();
}
const active = (page: Page) =>
  main(page)
    .locator('.ap-mode')
    .filter({ has: page.locator('.ap-tag') });

async function fillAddress(page: Page, ip: string, gateway: string): Promise<void> {
  await main(page).getByRole('textbox', { name: 'Router address', exact: true }).fill(ip);
  await main(page).getByRole('textbox', { name: 'Gateway address', exact: true }).fill(gateway);
}
async function wiredForm(page: Page): Promise<void> {
  await openMode(page, AP, 'Wired Access Point');
  await fillAddress(page, AP_NEW, GW);
  const dns = main(page).getByRole('textbox', { name: 'DNS server(s)' });
  for (const x of await main(page)
    .getByRole('button', { name: /^Remove \d/ })
    .all())
    await x.click();
  await dns.fill(GW);
  await dns.press('Enter');
  await main(page).getByRole('button', { name: 'Enable Wired Access Point Mode' }).click();
  await expect(dialog(page)).toBeVisible({ timeout: 60_000 });
}
async function gatewayForm(page: Page, at: string, to: string): Promise<void> {
  await openMode(page, at, 'Gateway');
  const panel = main(page).locator('.panel').filter({ hasText: 'Gateway Mode' }).first();
  await panel.locator('input').first().fill(to);
  await panel.locator('input').nth(1).fill('255.255.255.0');
  await panel.getByRole('button', { name: 'Switch to Gateway Mode' }).click();
  await expect(dialog(page)).toBeVisible({ timeout: 60_000 });
}
/** Keep at the new address, as the dialog asks for. */
async function keepAt(page: Page, ip: string): Promise<void> {
  await dialog(page)
    .getByRole('link', { name: new RegExp(ip.replace(/\./g, '\\.')) })
    .click({ timeout: 60_000 });
  await page.waitForURL(new RegExp(`^https?://${ip.replace(/\./g, '\\.')}/`), { timeout: 90_000 });
  await keepChanges(page, 90_000);
  expect(await waitFor(() => uciChanges(ip) === '', 30_000), 'nothing staged').toBe(true);
}
/** Nobody presses Keep: `at` must answer again with the settings of before. */
async function letRun(at: string, before: Record<string, string>): Promise<void> {
  const same = () => {
    if (!reachable(at)) return false;
    return changedConfigs(before, configSnapshot(at)).length === 0;
  };
  expect(await waitFor(same, 260_000, 5000), 'every setting as before, by itself').toBe(true);
  await settle(8000);
}
/** What rpcd puts back into the session of the page after a rollback is not part of the next step. */
const dropSessions = (ip: string) => sh(ip, 'rm -rf /var/run/rpcd/uci-*; true');

const own = (ip: string) => ({ ssid: OWN.ssid, key: OWN.key, bssid: netOnAir(ip, 'hil_own0')!.mac });
const running = (ip: string, name: string) => sh(ip, `pidof ${name} >/dev/null && echo yes || echo no`) === 'yes';
const inBridge = (ip: string, dev: string) =>
  sh(ip, `[ -e /sys/class/net/br-lan/brif/${dev} ] && echo yes || echo no`) === 'yes';
const internet = (ip: string) => trySh(ip, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo ok') === 'ok';
const names = (ip: string) => trySh(ip, 'nslookup openwrt.org >/dev/null 2>&1 && echo ok') === 'ok';

test('@mutate @risky @xmode MODE-01 MODE-07 to Wired Access Point and back: not kept, kept, a device behind it', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await startBench('wan', 28);
  const bench = benchConfigs();
  await wiredForm(page);
  expect(await waitFor(() => reachable(AP_NEW), 80_000), 'the change is active while it waits').toBe(true);
  await letRun(AP, bench);
  expect(fw4Loaded(AP), 'firewall runs').toBe(true);
  expect(running(AP, 'odhcpd')).toBe(true);
  dropSessions(AP);
  ok('MODE-01', 'not kept: every setting as before');

  await wiredForm(page);
  await keepAt(page, AP_NEW);
  const R2 = AP_NEW;
  expect(uciGet(R2, 'network.lan.proto')).toBe('static');
  expect(uciGet(R2, 'network.lan.ipaddr').split('/')[0]).toBe(AP_NEW);
  expect(uciGet(R2, 'network.lan.gateway')).toBe(GW);
  expect(uciGet(R2, 'network.lan.dns')).toBe(GW);
  expect(uciGet(R2, 'dhcp.lan.ignore')).toBe('1');
  for (const o of ['ra', 'dhcpv6']) expect(uciGet(R2, `dhcp.lan.${o}`)).toBe('disabled');
  for (const i of ['wan', 'wan6']) expect(uciGet(R2, `network.${i}.disabled`)).toBe('1');
  expect(sh(R2, 'ip route show default')).toMatch(new RegExp(`^default via ${GW} dev br-lan`));
  ok('MODE-01', 'LAN address, gateway and DNS saved, DHCP server off, WAN off');
  expect(inBridge(R2, 'lan1'), 'the WAN port (lan1 here) is in the LAN').toBe(true);
  expect(ubus<{ up: boolean }>(R2, 'network.interface.wan', 'status').up).toBe(false);
  ok('MODE-01', 'the WAN port is part of the LAN');
  const off = () => {
    const b = bootState(R2);
    return !b.firewall && !b.odhcpd && !running(R2, 'odhcpd') && !fw4Loaded(R2);
  };
  expect(await waitFor(off, 40_000), 'firewall and DHCPv6 service stopped and off at boot').toBe(true);
  ok('MODE-01', 'firewall and DHCP services are off after Keep, as chosen');

  await netsUp(R2, ['hil_own0']);
  who = await station({ on: GW, ...own(R2), leaseFrom: GW, gateway: GW, behind: true });
  expect(who.ip, 'address from the main router').toMatch(/^192\.168\.1\./);
  expect(who.online(), 'internet behind the access point').toBe(true);
  ok('MODE-01', 'a client behind it gets its address from the main router and has internet');
  await who.leave();
  who = undefined;

  expect(new URL(page.url()).hostname).toBe(AP_NEW);
  await openMode(page, AP_NEW);
  await expect(active(page)).toHaveCount(1);
  await expect(active(page)).toContainText('Wired Access Point');
  await expect(main(page).getByRole('textbox', { name: 'Router address', exact: true })).toHaveValue(AP_NEW);
  ok('MODE-01', 'Flux opens at the new address and shows Wired Access Point as active');

  // Back to Gateway Mode, first without Keep.
  const asAp = configSnapshot(R2);
  await gatewayForm(page, R2, LAN);
  expect(
    await waitFor(() => trySh(AP, 'uci -q get dhcp.lan.ignore; true') === '0', 80_000),
    'the change is active while it waits'
  ).toBe(true);
  await letRun(R2, asAp);
  expect(bootState(R2), 'services at boot as before').toMatchObject({ firewall: false, odhcpd: false });
  expect(await waitFor(off, 60_000), 'and stopped again').toBe(true);
  dropSessions(R2);
  ok('MODE-07', 'not kept: still an access point, services as before');

  await gatewayForm(page, R2, LAN);
  expect(await waitFor(() => trySh(AP, 'uci -q get dhcp.lan.ignore; true') === '0', 80_000)).toBe(true);
  expect(await waitFor(() => fw4Loaded(AP) && running(AP, 'odhcpd'), 40_000), 'they run while it waits').toBe(true);
  const waiting = bootState(AP);
  await keepAt(page, LAN);
  expect(waiting, 'before Keep they do not start at boot').toMatchObject({ firewall: false, odhcpd: false });
  expect(
    await waitFor(() => Object.values(bootState(AP)).every(Boolean), 40_000),
    'after Keep they start at every boot'
  ).toBe(true);
  ok('MODE-07', 'services start on Keep only');
  expect(uciGet(AP, 'dhcp.lan.ignore')).not.toBe('1');
  expect(uciGet(AP, 'dhcp.lan.ra')).toBe('server');
  expect(uciGet(AP, 'network.lan.gateway')).toBe('');
  expect(uciGet(AP, 'network.wan.disabled')).not.toBe('1');
  expect(inBridge(AP, 'lan1'), 'the WAN port is out of the LAN').toBe(false);
  expect(fw4Loaded(AP)).toBe(true);
  expect(internet(AP) && names(AP), 'internet over the WAN port').toBe(true);
  ok('MODE-07', 'from Wired Access Point: DHCP server, firewall and WAN are on again');

  await netsUp(AP, ['hil_own0']);
  who = await station({ on: GW, ...own(AP), leaseFrom: AP, gateway: LAN });
  expect(who.ip).toMatch(/^192\.168\.77\./);
  expect(who.online(), 'internet through this router').toBe(true);
  ok('MODE-07', 'a client gets its address from this router again');
});

test('@mutate @risky @xmode S1c S1c-RB with a Wi-Fi uplink: Revert, no Keep, then kept', async ({ page }) => {
  test.setTimeout(1_800_000);
  await startBench('wan', 30);
  // The Wi-Fi uplink as Extend Wi-Fi writes it.
  await startUpstream(GW, { radio: 'radio0', net: '192.168.88' });
  sh(
    AP,
    `uci -q get network.wwan >/dev/null || { uci set network.wwan=interface; uci set network.wwan.proto=dhcp; }
uci set wireless.hil_sta=wifi-iface; uci set wireless.hil_sta.device=radio0; uci set wireless.hil_sta.mode=sta; uci set wireless.hil_sta.network=wwan; uci set wireless.hil_sta.ssid='${UP.ssid}'; uci set wireless.hil_sta.encryption=psk2; uci set wireless.hil_sta.key='${UP.key}'
uci commit; /etc/init.d/network reload; wifi reload; true`
  );
  expect(await waitFor(() => linked('phy0-sta0'), 90_000), 'R2 has a Wi-Fi uplink').toBe(true);
  const bench = benchConfigs();

  await wiredForm(page);
  await dialog(page)
    .getByRole('button', { name: /^Revert/ })
    .click();
  await letRun(AP, bench);
  dropSessions(AP);
  ok('S1c-RB', 'Revert: every setting as before');

  await wiredForm(page);
  let seen = '';
  const listen = setInterval(() => {
    void said(page).then(
      (t) => (seen += ` ${t}`),
      () => {}
    );
  }, 1000);
  try {
    await letRun(AP, bench);
    ok('S1c-RB', 'no Keep: every setting as before by itself');
    for (let i = 0; i < 20 && !/not kept|restored/i.test(seen); i++) await settle(1500);
  } finally {
    clearInterval(listen);
  }
  expect(seen, 'what the page said').toMatch(/not kept|restored/i);
  dropSessions(AP);
  ok('S1c-RB', 'the page says that the change was not kept');

  await wiredForm(page);
  await keepAt(page, AP_NEW);
  const R2 = AP_NEW;
  expect(uciGet(R2, 'network.lan.proto')).toBe('static');
  expect(uciGet(R2, 'network.lan.gateway')).toBe(GW);
  expect(uciGet(R2, 'network.lan.dns')).toBe(GW);
  expect(uciGet(R2, 'network.wan.disabled')).toBe('1');
  ok('S1c', 'static LAN address with the Gateway as gateway and DNS, WAN off');
  expect(uciGet(R2, 'dhcp.lan.ignore')).toBe('1');
  expect(sh(R2, 'cat /var/etc/dnsmasq.conf.* 2>/dev/null | grep -c "^dhcp-range=set:lan"; true')).toBe('0');
  ok('S1c', 'no addresses are handed out on the access point');
  expect(uciGet(R2, 'wireless.hil_sta'), 'the section of the uplink').toBe('');
  expect(await waitFor(() => !sh(R2, 'iw dev').includes('phy0-sta0'), 40_000), 'and its interface').toBe(true);
  ok('S1c', 'a Wi-Fi uplink is removed');
  expect(sh(R2, 'ip route show default')).toContain(`via ${GW} dev br-lan`);
  expect(internet(R2) && names(R2), 'internet and names').toBe(true);
  ok('S1c', 'internet through the Gateway');
  expect(uciChanges(R2)).toBe('');
  ok('S1c', 'nothing left staged');
});

test('@mutate @risky @xmode MODE-02 an address that is taken is refused and named', async ({ page }) => {
  test.setTimeout(900_000);
  await startBench('mgmt');
  const laptop = sh(
    GW,
    `for a in $(ip neigh show dev br-lan | awk '/lladdr/ && $1 ~ /^192\\.168\\.1\\./ && $1 != "${AP}" {print $1}'); do ping -c 1 -W 1 $a >/dev/null 2>&1 && echo $a && break; done; true`
  );
  expect(laptop, 'another device on the network').toMatch(/^192\.168\.1\.\d+$/);
  const before = benchConfigs();
  await openMode(page, AP, 'Wired Access Point');
  // The address of the main router must never really be taken by R2, not even for a rollback window: the last step of
  // a change (apply) is held back and counted.
  let applied = 0;
  await page.route('**/ubus', async (route) => {
    const body = route.request().postData() ?? '';
    if (!/"uci"\s*,\s*"apply"/.test(body)) return route.fallback();
    applied++;
    await route.abort();
  });
  const messages: Record<string, string> = {};
  for (const ip of [GW, laptop]) {
    await fillAddress(page, ip, GW);
    await main(page).getByRole('button', { name: 'Enable Wired Access Point Mode' }).click();
    await settle(12_000);
    messages[ip] = await said(page);
    expect(applied, `${ip} was accepted; page: "${messages[ip]}"`).toBe(0);
    ok(
      'MODE-02',
      ip === GW ? 'the address of the main router is refused' : 'an address that another device uses is refused'
    );
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
  }
  for (const ip of [GW, laptop]) expect(messages[ip], 'the message names the address').toContain(ip);
  ok('MODE-02', 'the message names the conflict');
  expect(changedConfigs(before, benchConfigs())).toEqual([]);
  expect(uciChanges(AP), 'nothing staged').toBe('');
  ok('MODE-02', 'nothing is written');
});

/** Wireless AP / Bridge: scan, choose the test network and type its password. */
async function chooseMain(page: Page, type: 'wds' | 'repeater', key: string | null): Promise<void> {
  await openMode(page, AP, 'Wireless AP / Bridge');
  await main(page).locator(`input[name="wtype"][value="${type}"]`).check();
  await main(page).getByRole('button', { name: 'Scan Wi-Fi' }).click();
  const list = main(page)
    .locator('.ap-scan button')
    .filter({ has: page.locator('b', { hasText: UP.ssid }) });
  for (let i = 0; i < 4; i++) {
    await expect(main(page).getByRole('button', { name: /^(Rescan|Scan) Wi-Fi$/ })).toBeEnabled({ timeout: 90_000 });
    if (await list.count()) break;
    await main(page)
      .getByRole('button', { name: /^(Rescan|Scan) Wi-Fi$/ })
      .click();
  }
  await list.first().click();
  const pw = main(page).getByPlaceholder('Main Wi-Fi password');
  if (key === null) await expect(pw, 'an open network asks for no password').toHaveCount(0);
  else await pw.fill(key);
  if (type === 'wds') await fillAddress(page, AP_NEW, GW);
}
const enableWds = (page: Page) => main(page).getByRole('button', { name: 'Enable Wireless WDS Bridge' }).click();
const linked = (dev: string) => (trySh(AP, `iw dev ${dev} link`) ?? '').includes('Connected to');

test('@mutate @risky @xmode MODE-03 MODE-07 wireless bridge to a main router that supports it, and back', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await startBench('mgmt', 28);
  // The test network of R1 is a part of its LAN and answers in 4-address mode.
  await startUpstream(GW, { radio: 'radio1', net: 'lan', opts: { wds: '1' } });
  await chooseMain(page, 'wds', UP.key);
  ok('MODE-03', 'the scan lists the main router, a password is asked for');
  await enableWds(page);
  await expect(dialog(page)).toBeVisible({ timeout: 60_000 });
  await keepAt(page, AP_NEW);

  expect(linked('phy1-sta0'), 'the link is up').toBe(true);
  expect(sh(AP, 'iw dev phy1-sta0 info')).toMatch(/4addr: on/);
  expect(inBridge(AP, 'phy1-sta0')).toBe(true);
  ok('MODE-03', 'the link is up in 4-address mode and part of the LAN bridge');

  await netsUp(AP, ['hil_own0']);
  who = await station({ on: GW, ...own(AP), leaseFrom: GW, gateway: GW, behind: true });
  expect(who.ip).toMatch(/^192\.168\.1\./);
  expect(who.online(), 'internet behind the bridge').toBe(true);
  ok('MODE-03', 'a device behind the bridge gets its address from the main router');
  await who.leave();
  who = undefined;

  // Without the cable of the test, so that only the bridge can carry it.
  sh(
    AP,
    `(ip link set lan1 down; sleep 12; { ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo internet; nslookup openwrt.org >/dev/null 2>&1 && echo names; } > /tmp/hil-bench/air.txt; sleep 13; ip link set lan1 up) >/dev/null 2>&1 &`
  );
  await settle(6000);
  expect(trySh(GW, `ping -c 3 -W 2 ${AP_NEW} >/dev/null 2>&1 && echo ok`), 'R1 reaches it over the air').toBe('ok');
  expect(await waitFor(() => reachable(AP), 60_000), 'cable back').toBe(true);
  expect(sh(AP, 'cat /tmp/hil-bench/air.txt').split('\n'), 'internet and names on the bridge itself').toEqual([
    'internet',
    'names'
  ]);
  ok('MODE-03', 'the bridge itself is reachable and has internet');

  await openMode(page, AP_NEW);
  await expect(active(page)).toHaveCount(1);
  await expect(active(page)).toContainText('Wireless AP / Bridge');
  ok('MODE-03', 'after a reload the page shows Wireless AP / Bridge as active');

  await gatewayForm(page, AP_NEW, LAN);
  await keepAt(page, LAN);
  expect(sh(AP, 'uci show wireless | grep -c "mode=\'sta\'"; true'), 'no client section left').toBe('0');
  expect(sh(AP, 'iw dev')).not.toContain('phy1-sta0');
  expect(uciGet(AP, 'network.wan.disabled')).not.toBe('1');
  expect(uciGet(AP, 'dhcp.lan.ignore')).not.toBe('1');
  ok('MODE-07', 'from the wireless bridge: the link is gone, WAN is on again');
});

const NO_LINK =
  /not connected|no connection|did not connect|could not connect|has not got an address|password may be wrong|no link/i;
for (const [what, wds, key] of [
  ['a wrong password', '1', 'hil-Wrong-0000'],
  ['a main router without 4-address support', '', UP.key]
] as const) {
  test(`@mutate @risky @xmode MODE-04 ${what}: not kept, every setting as before`, async ({ page }) => {
    test.setTimeout(900_000);
    await startBench('mgmt');
    await startUpstream(GW, { radio: 'radio1', net: 'lan', ...(wds ? { opts: { wds } } : {}) });
    const before = benchConfigs();
    await chooseMain(page, 'wds', key);
    await enableWds(page);
    expect(await waitFor(() => changedConfigs(before, benchConfigs()).length > 0, 60_000), 'applied').toBe(true);
    await letRun(AP, before);
    await netsUp(AP, ['hil_own0', 'hil_own1']);
    if (!wds) ok('MODE-04', 'a main router without 4-address support: not kept, every setting as before');
    else ok('MODE-04', 'a wrong password: not kept, every setting as before');
  });
  test(`@mutate @risky @xmode MODE-04 ${what}: the page says that there is no connection`, async ({ page }) => {
    test.setTimeout(900_000);
    await startBench('mgmt');
    await startUpstream(GW, { radio: 'radio1', net: 'lan', ...(wds ? { opts: { wds } } : {}) });
    await chooseMain(page, 'wds', key);
    await enableWds(page);
    let seen = '';
    for (let i = 0; i < 60 && !NO_LINK.test(seen); i++) {
      await settle(1500);
      seen = await said(page);
    }
    expect(seen, 'what the page says about the link').toMatch(NO_LINK);
    if (!wds) ok('MODE-04', 'a main router without 4-address support: the page says that there is no connection');
    else ok('MODE-04', 'a wrong password: the page says that there is no connection');
  });
}

test('@mutate @risky @xmode MODE-04 a password that is too short is refused', async ({ page }) => {
  test.setTimeout(900_000);
  await startBench('mgmt');
  await startUpstream(GW, { radio: 'radio1', net: 'lan', opts: { wds: '1' } });
  const before = benchConfigs();
  await chooseMain(page, 'wds', 'short');
  await enableWds(page);
  await expect(page.locator('.toast-msg').filter({ hasText: /8/ })).toBeVisible({ timeout: 20_000 });
  await expect(dialog(page)).toHaveCount(0);
  expect(changedConfigs(before, benchConfigs())).toEqual([]);
  expect(uciChanges(AP)).toBe('');
  ok('MODE-04', 'a password that is too short is refused before anything is written');
});

/** Repeater to R1's test network with a range of its own. */
async function repeat(page: Page, key: string | null): Promise<void> {
  await chooseMain(page, 'repeater', key);
  await main(page).getByRole('button', { name: 'Connect as Repeater' }).click();
  await keepChanges(page, 90_000);
  const up = () => /^192\.168\.88\./.test(sh(AP, "ip -4 -br addr show phy0-sta0 | awk '{print $3}'; true"));
  expect(await waitFor(up, 60_000), 'address from the main router').toBe(true);
}

test('@mutate @risky @xmode MODE-05 MODE-07 repeater on a WPA2 network with a sign-in page, and back', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await startBench('mgmt', 28);
  await startUpstream(GW, { radio: 'radio0', net: '192.168.88' });
  await repeat(page, UP.key);
  await netsUp(AP, ['hil_own0', 'hil_own1']);
  who = await station({ on: GW, ...own(AP), leaseFrom: AP, gateway: LAN });
  sh(
    GW,
    `nft add table inet hil_seen; nft add chain inet hil_seen f '{ type filter hook prerouting priority -300; }'
nft add rule inet hil_seen f iifname br-hilmain ip saddr 192.168.77.0/24 counter comment '"inner"'
nft add rule inet hil_seen f iifname br-hilmain ip saddr 192.168.88.0/24 counter comment '"router"'`
  );
  expect(who.online(), 'internet for a device behind the repeater').toBe(true);
  expect(who.sh('nslookup openwrt.org 192.168.77.1 >/dev/null 2>&1 && echo ok || echo no'), 'and names').toBe('ok');
  ok('MODE-05', 'a WPA2 network: address from it, internet for a LAN client');
  const count = (name: string) =>
    Number(new RegExp(`packets (\\d+) .*"${name}"`).exec(sh(GW, 'nft list table inet hil_seen'))?.[1] ?? -1);
  expect(count('router'), 'its traffic arrives with the address of the repeater').toBeGreaterThan(0);
  expect(count('inner'), 'no inner address on the main network').toBe(0);
  ok('MODE-05', 'LAN clients are hidden behind the router');
  const heard = () => scanFrom(GW, 'phy0-ap0').some((n) => n.bssid === netOnAir(AP, 'hil_own0')?.mac);
  expect(await waitFor(heard, 60_000, 5000), 'R1 hears the own network').toBe(true);
  expect(netOnAir(AP, 'hil_own1'), 'own 5 GHz network').not.toBeNull();
  ok('MODE-05', 'own networks stay on the air');

  // A sign-in page as in a hotel: every web request ends there, under a name that only this network knows.
  sh(
    GW,
    `mkdir -p /tmp/hilweb && echo 'HIL sign-in page' > /tmp/hilweb/index.html
(uhttpd -f -p 192.168.88.1:18080 -h /tmp/hilweb -E /index.html >/dev/null 2>&1 & echo $! > /tmp/hilweb.pid)
nft add table inet hil_portal; nft add chain inet hil_portal d '{ type nat hook prerouting priority -110; }'
nft add rule inet hil_portal d iifname br-hilmain tcp dport 80 redirect to :18080
uci set dhcp.hil_portal=domain; uci set dhcp.hil_portal.name=signin.hil-hotel.test; uci set dhcp.hil_portal.ip=192.168.88.1; uci commit dhcp; /etc/init.d/dnsmasq reload; sleep 3`
  );
  expect(who.sh('curl -s -m 10 --interface $L http://1.1.1.1/'), 'any web address leads to it').toContain(
    'HIL sign-in'
  );
  const name = who.sh('nslookup signin.hil-hotel.test 192.168.77.1 2>&1; true');
  expect(name, 'the name of the sign-in page is known behind the repeater').toContain('192.168.88.1');
  ok('MODE-05', 'a sign-in page of the network opens for a LAN client');
  await who.leave();
  who = undefined;

  await gatewayForm(page, AP, LAN);
  await keepChanges(page, 120_000);
  expect(sh(AP, 'uci show wireless | grep -c "mode=\'sta\'"; true'), 'no Wi-Fi uplink left').toBe('0');
  expect(await waitFor(() => !sh(AP, 'iw dev').includes('phy0-sta0'), 40_000)).toBe(true);
  expect(uciGet(AP, 'network.wan.disabled')).not.toBe('1');
  ok('MODE-07', 'from the repeater: the Wi-Fi uplink is gone, WAN is on again');
});

test('@mutate @risky @xmode MODE-05 repeater on an open network', async ({ page }) => {
  test.setTimeout(900_000);
  await startBench('mgmt');
  await startUpstream(GW, { radio: 'radio0', net: '192.168.88', key: null });
  await repeat(page, null);
  expect(internet(AP), 'internet over the open network').toBe(true);
  ok('MODE-05', 'an open network: joined without a password');
});

test('@mutate @risky @xmode MODE-06 the upstream has the range of the LAN: R2 stays reachable', async ({ page }) => {
  test.setTimeout(900_000);
  await startBench('mgmt');
  await startUpstream(GW, { radio: 'radio0', net: '192.168.77', host: 254 });
  await chooseMain(page, 'repeater', UP.key);
  await main(page).getByRole('button', { name: 'Connect as Repeater' }).click();
  // From a device of its own LAN: the page still opens at the router's address.
  const lanIp = () => uciGet(AP, 'network.lan.ipaddr').split('/')[0]!;
  for (let i = 0; i < 6; i++) {
    await settle(10_000);
    if (!netOnAir(AP, 'hil_own0')) continue;
    who = await station({ on: GW, ...own(AP), leaseFrom: AP, gateway: lanIp() });
    break;
  }
  expect(who, 'a device joins the own network').toBeTruthy();
  expect(who!.sh(`curl -sk -m 10 --interface $L -o /dev/null -w '%{http_code}' https://${lanIp()}/flux/`)).toBe('200');
  ok('MODE-06', 'the router stays reachable at its address');
});
test('@mutate @risky @xmode MODE-06 the upstream has the range of the LAN: refused or moved, both ranges named', async ({
  page
}) => {
  test.setTimeout(900_000);
  await startBench('mgmt');
  await startUpstream(GW, { radio: 'radio0', net: '192.168.77', host: 254 });
  await chooseMain(page, 'repeater', UP.key);
  await main(page).getByRole('button', { name: 'Connect as Repeater' }).click();
  let seen = '';
  for (let i = 0; i < 50 && !/192\.168\.77\./.test(seen); i++) {
    await settle(1500);
    seen = await said(page);
  }
  expect(seen, 'the page names the range that both use').toMatch(/192\.168\.77\./);
  expect(seen, 'and whose it is').toMatch(new RegExp(`${UP.ssid}|upstream|uplink|main (router|Wi-Fi|network)`, 'i'));
  ok('MODE-06', 'the message names both ranges');
  const lan = uciGet(AP, 'network.lan.ipaddr');
  const sta = sh(AP, 'uci show wireless | grep -c "mode=\'sta\'"; true');
  expect(sta === '0' || !lan.startsWith('192.168.77.'), `refused (client sections: ${sta}) or moved (LAN ${lan})`).toBe(
    true
  );
  ok('MODE-06', 'an upstream network with the range of the LAN is refused or the LAN is moved');
});

/** Guest, IoT (both made on their pages), a VPN server, a port forward and a Wi-Fi schedule. */
async function furnish(page: Page): Promise<void> {
  await signIn(page, AP);
  await openRoute(page, 'guest-wi-fi');
  await page.getByRole('button', { name: 'Create guest network' }).click();
  await keepChanges(page, 120_000);
  await openRoute(page, 'iot-wi-fi');
  await main(page).getByRole('button', { name: 'Create IoT Wi-Fi' }).click();
  await keepChanges(page, 120_000);
  sh(
    AP,
    `uci set firewall.hil_pf=redirect; uci set firewall.hil_pf.name=hil-forward; uci set firewall.hil_pf.target=DNAT; uci set firewall.hil_pf.src=wan; uci set firewall.hil_pf.dest=lan; uci set firewall.hil_pf.proto=tcp; uci set firewall.hil_pf.src_dport=18022; uci set firewall.hil_pf.dest_ip=192.168.77.50; uci set firewall.hil_pf.dest_port=22
uci set network.hil_vpn=interface; uci set network.hil_vpn.proto=wireguard; uci set network.hil_vpn.private_key="$(head -c 32 /dev/urandom | base64)"; uci set network.hil_vpn.listen_port=18820; uci set network.hil_vpn.addresses=10.77.9.1/24
uci set flux.wifisched_hil=wifisched; uci set flux.wifisched_hil.ssid='${OWN.ssid}'; uci set flux.wifisched_hil.enabled=1; uci set flux.wifisched_hil.days='mon tue wed thu fri sat sun'; uci set flux.wifisched_hil.off_from=00:01; uci set flux.wifisched_hil.off_to=00:00
uci commit; /etc/init.d/firewall reload >/dev/null 2>&1; /etc/init.d/network reload; true`,
    90_000
  );
}
const guestSection = () =>
  sh(AP, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='guest'$/\\1/p"`)
    .split('\n')
    .find((s) => uciGet(AP, `wireless.${s}.device`) === 'radio0')!;

test('@mutate @risky @xmode MODE-08 a furnished router: what stops working is listed before the change', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await startBench('mgmt');
  await furnish(page);
  await openMode(page, AP, 'Wired Access Point');
  await fillAddress(page, AP_NEW, GW);
  // Nothing may be applied before the list is confirmed.
  const before = benchConfigs();
  await main(page).getByRole('button', { name: 'Enable Wired Access Point Mode' }).click();
  await settle(8000);
  const text = `${await said(page)} ${await main(page).innerText()}`;
  expect(changedConfigs(before, benchConfigs()), 'nothing applied yet').toEqual([]);
  for (const word of [/guest/i, /IoT/, /VPN|WireGuard/i, /port forward/i, /schedule/i])
    expect(text, `the page lists ${word}`).toMatch(word);
  ok('MODE-08', 'guest, IoT, VPN, port forwards and schedule are listed before the change');
});
test('@mutate @risky @xmode MODE-08 a furnished router: kept as access point, working again as Gateway', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await startBench('wan', 28);
  await furnish(page);
  const mine = (ip: string) =>
    sh(
      ip,
      "uci show | grep -E '^(network|dhcp|firewall|wireless|flux)\\.(guest|iot|hil_pf|hil_vpn|wifisched)[^=]*=' | sort"
    );
  const had = mine(AP);
  expect(had.split('\n').length, 'guest, IoT and the rest are set up').toBeGreaterThan(20);
  await wiredForm(page);
  await keepAt(page, AP_NEW);
  expect(mine(AP_NEW), 'all of it is still there').toBe(had);
  ok('MODE-08', 'the settings are kept while it is an access point');

  await gatewayForm(page, AP_NEW, LAN);
  await keepAt(page, LAN);
  expect(mine(AP)).toBe(had);
  const sec = guestSection();
  const guest = (await netsUp(AP, [sec]))[sec]!;
  who = await station({
    on: GW,
    ssid: uciGet(AP, `wireless.${sec}.ssid`),
    key: uciGet(AP, `wireless.${sec}.key`),
    bssid: guest,
    leaseFrom: AP,
    gateway: uciGet(AP, 'network.guest.ipaddr').split('/')[0]!
  });
  expect(who.online(), 'a guest has internet again').toBe(true);
  expect(sh(AP, 'nft list table inet fw4'), 'the port forward is loaded').toMatch(
    /18022.*dnat ip to 192\.168\.77\.50:22/
  );
  expect(ubus<{ up: boolean }>(AP, 'network.interface.hil_vpn', 'status').up, 'the VPN is up').toBe(true);
  expect(sh(AP, 'nft list table inet fw4'), 'the IoT zone is loaded').toContain('chain forward_iot');
  // Quiet all day but one minute: the runner would turn the network off now (it is not started here).
  const dry = JSON.parse(sh(AP, 'ucode /usr/libexec/flux/wifi-sched.uc --dry-run')) as { quietSsids: string[] };
  expect(dry.quietSsids, 'the schedule counts').toContain(OWN.ssid);
  ok('MODE-08', 'back in Gateway Mode they work again');
});
