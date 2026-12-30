// The Access Map against real packets (lib/mapCheck.ts): AMAP-01 every cell with a guest, a smart home, an own and a VPN
// network | AMAP-02 single rules, a zone with two networks, no internet zone | AMAP-03 purposes, their gaps and the fixes.
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, expectColumn } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { outside } from './lib/laptop';
import {
  createNet,
  deviceSender,
  internetSender,
  joinNet,
  passes,
  routeToGateway,
  shownPath,
  startSeeing,
  stopSeeing,
  writeOwnNet,
  wrongIn,
  type OtherNet,
  type Sender
} from './lib/mapCheck';
import { lanServer, relayFromOutside, stopLanServers, stopRelays, wanIp } from './lib/outside';
import { dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot, sh, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { addWgDevice, createWgServer } from './lib/vpnPage';
import { WG_PKG, dropWgPeers, wgInstall, wgPeer } from './lib/wgPeer';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const OWN_GW = '10.207.31.1';
const KEY = 'hil-own-net-31';
const NET = 'The internet';
const ROUTER = 'This router';
let before: Both;
let pkgs: PackageState;
let pkgsPeer: PackageState;

test.beforeEach(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
  pkgs = packageState(DUT);
  pkgsPeer = packageState(PEER);
});
test.afterEach(() => {
  test.setTimeout(900_000);
  stopSeeing();
  stopRelays();
  dropWgPeers();
  stopLanServers();
  dropPackages(pkgs, [WG_PKG]);
  dropPackages(pkgsPeer, [WG_PKG]);
  putBoth(before);
  sh(DUT, 'fw4 -q reload');
});

/** A device of the LAN: an address of R2 whose packets go to the Gateway over the cable. */
function lanDevice(): Sender {
  const srv = lanServer();
  routeToGateway(3, srv.ip, DUT, 'br-lan');
  return deviceSender('a device of the LAN', srv.ip);
}
async function openMap(page: Page) {
  await openRoute(page, 'access-map');
  await expect(main(page).locator('.am-grid')).toBeVisible({ timeout: 60_000 });
  await main(page).getByRole('button', { name: 'Refresh' }).click();
  await expect(main(page).getByRole('button', { name: 'Refresh' })).toBeEnabled({ timeout: 60_000 });
}

test('@mutate @amap AMAP-01 Every cell of the map does what it says', async ({ page }) => {
  test.setTimeout(3_000_000);
  await wgInstall(DUT, true);
  await wgInstall(PEER, false);
  await signIn(page, DUT);
  const guest = await createNet(page, 'guest');
  const iot = await createNet(page, 'iot');
  const own = writeOwnNet(OWN_GW, KEY);
  const port = await createWgServer(page);
  const { conf } = await addWgDevice(page, 'hil-map');
  const relay = await relayFromOutside(port);
  const peer = wgPeer(0, conf, relay.endpoint);
  expect(await waitFor(() => peer.ping('10.66.66.1'), 60_000, 3000), 'the VPN device is connected').toBe(true);

  const nets: Record<string, OtherNet> = { guest, iot, hilown: own };
  const from: Record<string, Sender> = {
    [guest.zone]: await joinNet(0, 'guest', guest),
    [iot.zone]: await joinNet(1, 'iot', iot),
    [own.zone]: await joinNet(2, 'hilown', own)
  };
  const lan = lanDevice();
  const lanFree = DUT.replace(/\d+$/, '77');
  const away = outside().address;
  startSeeing();
  await openMap(page);
  const zones = ['lan', guest.zone, iot.zone, own.zone];
  for (const z of zones)
    await expect(
      main(page)
        .locator('.am-rowbtn')
        .filter({ hasText: new RegExp(`^${z}$`) })
    ).toBeVisible();

  const wrong: Record<string, string[]> = {};
  const check = async (row: string, a: string, sender: Sender, b: string, to: string) => {
    const bad = await wrongIn(await shownPath(page, a, b), sender, to);
    (wrong[row] ??= []).push(...bad.map((t) => `${a} to ${b}: ${t}`));
  };
  const others = Object.values(nets);

  let row = 'LAN to router, internet and back: the cell says what a packet does';
  await check(row, 'lan', lan, ROUTER, DUT);
  await check(row, 'lan', lan, NET, away);
  await check(row, NET, internetSender, 'lan', lanFree);
  await check(row, NET, internetSender, ROUTER, wanIp());
  for (const n of others) await check(row, 'lan', lan, n.zone, n.free);
  expect(wrong[row], 'cells of the LAN').toEqual([]);
  proof('AMAP-01', 'LAN to router, internet and back: the cell says what a packet does');

  for (const [n, what] of [
    [guest, 'guest: the same for each cell'],
    [iot, 'smart home: the same for each cell'],
    [own, 'an own network: the same for each cell']
  ] as const) {
    row = what;
    const me = from[n.zone]!;
    // Its device really is on that network: names are answered there in every case.
    expect(await passes(me, n.gw, 'udp', 53), `${me.what} asks for a name`).toBe(n !== own);
    await check(row, n.zone, me, ROUTER, n.gw);
    await check(row, n.zone, me, NET, away);
    await check(row, n.zone, me, 'lan', lanFree);
    for (const o of others) if (o !== n) await check(row, n.zone, me, o.zone, o.free);
    await check(row, NET, internetSender, n.zone, n.free);
    expect(wrong[row], what).toEqual([]);
    proof('AMAP-01', what);
  }

  // A VPN device is part of the zone "lan": the same cells, and the line between the networks of that zone.
  row = 'the VPN network: the same for each cell';
  const vpn = deviceSender('a VPN device', peer.ip);
  await expect(main(page).locator('.am-detail')).toBeVisible();
  await main(page).getByRole('tab', { name: 'lan', exact: true }).click();
  await expect(main(page).locator('.zp-facts').first(), 'wg0 stands in the zone').toContainText('wg0');
  await check(row, 'lan', vpn, ROUTER, DUT);
  await check(row, 'lan', vpn, NET, away);
  await check(row, 'lan', vpn, 'lan', lanFree);
  await check(row, 'lan', lan, 'lan', '10.66.66.77');
  for (const n of others) await check(row, 'lan', vpn, n.zone, n.free);
  expect(wrong[row], 'cells for a VPN device').toEqual([]);
  proof('AMAP-01', 'the VPN network: the same for each cell');
});

test('@mutate @amap AMAP-02 A single rule, a zone with two networks, no internet zone', async ({ page }) => {
  test.setTimeout(1_500_000);
  await signIn(page, DUT);
  const own = writeOwnNet(OWN_GW, KEY);
  const me = await joinNet(2, 'hilown', own);
  const lanFree = DUT.replace(/\d+$/, '77');
  startSeeing();
  await openMap(page);
  expect(await wrongIn(await shownPath(page, 'hilown', 'lan'), me, lanFree)).toEqual([]);
  // What stock rules let through for everybody (ICMPv6) may stand here too: the new hole must be added to it.
  const first = (await shownPath(page, 'hilown', 'lan')).exceptions.map((e) => e.name);
  const rule = (id: string, options: string[]) =>
    sh(
      DUT,
      `uci set firewall.${id}=rule; for o in name='${id.replace('_', '-')}' src=hilown dest=lan target=ACCEPT ${options.join(' ')}; do uci set firewall.${id}.$o; done; uci commit firewall; fw4 -q reload`
    );
  rule('hil_port', ['proto=tcp', 'dest_port=18453']);
  await openMap(page);
  let shown = await shownPath(page, 'hilown', 'lan');
  expect(shown.outcome).toBe('Partly');
  expect(shown.exceptions.filter((e) => !first.includes(e.name))).toEqual([
    { allows: true, what: 'tcp 18453', name: 'Rule “hil-port”' }
  ]);
  proof('AMAP-02', 'a rule for one port makes the cell Partly and names the port');
  expect(await passes(me, lanFree, 'tcp', 18_453), 'the port of the rule').toBe(true);
  expect(await passes(me, lanFree, 'tcp', 18_454), 'the port beside it').toBe(false);
  proof('AMAP-02', 'the port gets through and another one does not');

  sh(DUT, 'uci delete firewall.hil_port');
  const one = DUT.replace(/\d+$/, '78');
  rule('hil_addr', ['proto=all', `dest_ip=${one}`]);
  await openMap(page);
  shown = await shownPath(page, 'hilown', 'lan');
  expect(shown.outcome).toBe('Partly');
  expect(shown.exceptions.find((e) => e.name.includes('hil-addr'))?.what).toContain(one);
  expect(await passes(me, one, 'tcp', 18_453), 'the address of the rule').toBe(true);
  expect(await passes(me, lanFree, 'tcp', 18_453), 'another address').toBe(false);
  proof('AMAP-02', 'a rule for one address does the same');

  // The own network joins the zone of the LAN: first its networks may talk to each other, then not.
  const zone = sh(DUT, 'uci show firewall | sed -n "s/^firewall\\.\\(.*\\)\\.name=\'lan\'$/\\1/p" | head -1');
  sh(
    DUT,
    `uci delete firewall.hil_addr; uci delete firewall.hil_zone; uci delete firewall.hil_fwd; uci add_list firewall.${zone}.network=hilown; uci commit firewall; fw4 -q reload`
  );
  await openMap(page);
  shown = await shownPath(page, 'lan', 'lan');
  expect(shown.outcome).toBe('Allowed');
  expect(await wrongIn(shown, me, lanFree)).toEqual([]);
  sh(DUT, `uci set firewall.${zone}.forward=REJECT; uci commit firewall; fw4 -q reload`);
  await openMap(page);
  shown = await shownPath(page, 'lan', 'lan');
  expect(shown.outcome).not.toBe('Allowed');
  expect(await wrongIn(shown, me, lanFree)).toEqual([]);
  proof('AMAP-02', 'a zone with two networks has its own row to itself');

  // Only in the settings, never loaded: the LAN keeps its internet while the page is looked at.
  const wan = sh(DUT, 'uci show firewall | sed -n "s/^firewall\\.\\(.*\\)\\.name=\'wan\'$/\\1/p" | head -1');
  sh(DUT, `uci delete firewall.${wan}; uci commit firewall`);
  await openMap(page);
  await expect(main(page).locator('.am-grid')).toBeVisible();
  shown = await shownPath(page, 'lan', NET);
  expect(shown.outcome).toBe('Blocked');
  await expect(main(page)).toContainText('No internet zone is set up.');
  proof('AMAP-02', 'without an internet zone the page says so and does not break');
});

test('@mutate @amap AMAP-03 Purposes: real gaps only, and a gap goes with its fix', async ({ page, browser }) => {
  test.setTimeout(1_800_000);
  await signIn(page, DUT);
  const own = writeOwnNet(OWN_GW, KEY);
  // Three gaps for a guest network, made on purpose: into the LAN, into the router, and no isolation on its Wi-Fi.
  sh(
    DUT,
    'uci set firewall.hil_zone.input=ACCEPT; uci set firewall.hil_gap=forwarding; uci set firewall.hil_gap.src=hilown; uci set firewall.hil_gap.dest=lan; uci commit firewall; fw4 -q reload'
  );
  const me = await joinNet(2, 'hilown', own);
  const lanFree = DUT.replace(/\d+$/, '77');
  const away = outside().address;
  startSeeing();
  await openMap(page);
  const purpose = main(page).getByLabel('What is this network for?');
  const stored = (z: string) => uciGet(DUT, `flux.zp_${z}.purpose`);
  const choose = async (zone: string, value: string) => {
    await main(page).getByRole('tab', { name: zone, exact: true }).click();
    await purpose.selectOption(value);
    expect(await waitFor(() => stored(zone) === value && uciChanges(DUT) === '', 30_000), `${zone}: ${value}`).toBe(
      true
    );
  };
  const gaps = async () => {
    await page.waitForTimeout(1000);
    const items = main(page).getByRole('list', { name: 'Does not match its purpose' }).getByRole('listitem');
    // The rule Allow-ICMPv6-Forward of every router lets some ICMPv6 into every zone. That is real, but nothing a purpose
    // can change (finding 24): it is left out here, and nothing else is.
    return (await items.allInnerTexts())
      .map((t) => t.replace(/\s+/g, ' ').trim())
      .filter((t) => !/^Check: Port forwards or firewall rules let some internet traffic into/.test(t));
  };
  const OTHER = /hilown can reach lan\./;
  const PAGES = /hilown can open the router’s settings pages/;
  const ISO = /“FluxHIL-Own” can see each other/;
  await choose('lan', 'trusted');
  expect(await gaps(), 'the LAN as trusted').toEqual([]);

  // What a packet does decides which gaps are real.
  const reachesLan = () => passes(me, lanFree, 'tcp', 18_455);
  const reachesPages = () => passes(me, own.gw, 'tcp', 443);
  expect([await reachesLan(), await reachesPages(), await passes(me, away, 'tcp', 18_455)]).toEqual([true, true, true]);
  const lists: Record<string, RegExp[]> = {
    guests: [OTHER, PAGES, ISO],
    'smart-home': [OTHER, PAGES],
    servers: [OTHER],
    kids: [],
    trusted: []
  };
  for (const [value, want] of Object.entries(lists)) {
    await choose('hilown', value);
    const have = await gaps();
    console.log(`AMAP-03 ${value}: ${have.join(' | ') || 'no gaps'}`);
    expect(have.length, `${value}: ${have.join(' | ')}`).toBe(want.length);
    for (const w of want) expect(have.join('\n')).toMatch(w);
  }
  proof('AMAP-03', 'each purpose lists only the gaps that are really there');

  await choose('hilown', 'guests');
  for (const [gap, still] of [
    [OTHER, reachesLan],
    [PAGES, reachesPages],
    [ISO, async () => uciGet(DUT, 'wireless.hil_own.isolate') !== '1']
  ] as [RegExp, () => Promise<boolean>][]) {
    const item = main(page).getByRole('listitem').filter({ hasText: gap });
    await item.getByRole('button').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Apply fix' }).click();
    await expect(item, `${gap} is gone from the list`).toHaveCount(0, { timeout: 150_000 });
    expect(await waitFor(() => uciChanges(DUT) === '', 60_000)).toBe(true);
    if (gap === ISO)
      await waitFor(() => sh(DUT, 'ubus call network.wireless status').includes('"isolate": true'), 60_000);
    expect(await still(), `${gap} after its fix`).toBe(false);
  }
  expect(await gaps(), 'no gap is left').toEqual([]);
  proof('AMAP-03', 'a gap goes after it is fixed');
  expect([stored('lan'), stored('hilown')]).toEqual(['trusted', 'guests']);
  await main(page).getByRole('tab', { name: 'lan', exact: true }).click();
  await expect(purpose).toHaveValue('trusted');
  proof('AMAP-03', 'the other networks keep their purpose');

  const other = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const p2 = await other.newPage();
    await signIn(p2, DUT);
    await openMap(p2);
    await main(p2).getByRole('tab', { name: 'hilown', exact: true }).click();
    await expect(main(p2).getByLabel('What is this network for?')).toHaveValue('guests');
    await main(p2).getByRole('tab', { name: 'lan', exact: true }).click();
    await expect(main(p2).getByLabel('What is this network for?')).toHaveValue('trusted');
  } finally {
    await other.close();
  }
  proof('AMAP-03', 'another browser shows the same purpose');
  expect(changedConfigs(before[DUT]!, configSnapshot(DUT)).sort(), 'only these files').toEqual(
    ['firewall', 'flux', 'network', 'wireless'].sort()
  );
});
