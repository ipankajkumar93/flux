// Extend Wi-Fi on R2 as a router of its own (standalone round only; bench and way back: lib/bench.ts).
// The upstream is a test network of R1 with its own range and internet.
import { test, expect } from '@playwright/test';
import { scanFrom } from './lib/autoChannelScript';
import { AP_NEW, LAN, OWN, benchConfigs, endBench, startBench } from './lib/bench';
import { COLUMN } from './lib/dut';
import { findNetwork, join, onlineOver, rollback, wwan, wwanAddress } from './lib/extend';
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
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { station, type Station } from './lib/station';
import { netOnAir, netsUp, writeNets } from './lib/testNets';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { UP, startUpstream, upstreamOff } from './lib/upstream';
import { cleanupProbe } from './lib/wifiClient';

const ok = (row: string, what: string) => proof(row, what, 'Standalone');
const NET = '192.168.88';
let gw0: Record<string, string> | undefined;
let who: Station | undefined;

test.beforeAll(() => {
  test.skip(COLUMN !== 'gw', 'R2 is standalone here, not an access point of the mesh');
  expect(uciGet(AP, 'flux.mesh.role') || 'standalone', 'R2 must be standalone (standalone round)').toBe('standalone');
});
test.beforeEach(() => {
  expect(uciChanges(GW), 'R1 starts clean').toBe('');
  gw0 = configSnapshot(GW);
});
test.afterEach(async () => {
  await who?.leave();
  who = undefined;
  cleanupProbe(GW);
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

const uplinkUp = () => wwanAddress(AP).startsWith(`${NET}.`);
/** R1 hears R2's own network, on this channel if one is given. */
const heard = (channel?: number) =>
  scanFrom(GW, 'phy0-ap0').some(
    (n) => n.bssid === netOnAir(AP, 'hil_own0')?.mac && (channel === undefined || n.channel === channel)
  );
const before4 = (a: Record<string, string>) => changedConfigs(a, benchConfigs());

test('@mutate @risky @xext EXT-01 join an upstream Wi-Fi: address, route, internet for a device, own networks', async ({
  page
}) => {
  test.setTimeout(900_000);
  await startBench('mgmt');
  await startUpstream(GW, { radio: 'radio0', net: NET });
  const row = await findNetwork(page, AP, UP.ssid);
  expect(await row.locator('.sig i.on').count(), 'its signal is shown').toBeGreaterThan(0);
  const said = await join(page, row, UP.key);
  expect(said, 'no warning').not.toMatch(/has not got an address/);
  await keepChanges(page, 120_000);
  await expect(page.locator('.main').getByRole('heading', { name: `Connected to ${UP.ssid}` })).toBeVisible({
    timeout: 60_000
  });
  ok('EXT-01', 'the network is listed with its signal and joined with the password');

  expect(uplinkUp(), 'address of the upstream').toBe(true);
  const s = wwan(AP);
  expect(
    s.route?.some((r) => r.target === '0.0.0.0' && r.nexthop === `${NET}.1`),
    'default route'
  ).toBe(true);
  expect(sh(AP, 'ip route show default')).toContain(`via ${NET}.1 dev ${s.l3_device}`);
  ok('EXT-01', 'the uplink has an address and a default route');

  await netsUp(AP, ['hil_own0', 'hil_own1']);
  expect(onlineOver(AP, s.l3_device!), 'the router is online').toBe(true);
  who = await station({
    on: GW,
    ssid: OWN.ssid,
    key: OWN.key,
    bssid: netOnAir(AP, 'hil_own0')!.mac,
    leaseFrom: AP,
    gateway: LAN
  });
  expect(who.online(), 'a device of its LAN is online').toBe(true);
  ok('EXT-01', 'internet over it for the router and a LAN client');
  await who.leave();
  who = undefined;

  expect(await waitFor(heard, 60_000, 5000), 'R1 hears the own 2.4 GHz network').toBe(true);
  const own5 = () => scanFrom(GW, 'phy1-ap0').some((n) => n.bssid === netOnAir(AP, 'hil_own1')?.mac);
  expect(await waitFor(own5, 90_000, 8000), 'R1 hears the own 5 GHz network').toBe(true);
  ok('EXT-01', 'own networks stay on the air on every band');
});

test('@mutate @risky @xext EXT-01 after a reload the pages show the uplink', async ({ page }) => {
  test.setTimeout(900_000);
  await startBench('mgmt');
  await startUpstream(GW, { radio: 'radio0', net: NET });
  await join(page, await findNetwork(page, AP, UP.ssid), UP.key);
  await keepChanges(page, 120_000);
  await page.reload();
  await signIn(page, AP);
  await openRoute(page, 'connection-vlan');
  await expect(page.locator('.main'), 'Connection shows the uplink').toContainText(wwanAddress(AP), {
    timeout: 60_000
  });
  await openRoute(page, 'extend-wi-fi');
  await expect(page.locator('.main'), 'Extend Wi-Fi shows what it is connected to').toContainText(UP.ssid, {
    timeout: 30_000
  });
  ok('EXT-01', 'after a reload the page and Connection show the uplink');
});

test('@mutate @risky @xext EXT-01 a network with a security that cannot be joined is refused', async ({ page }) => {
  test.setTimeout(900_000);
  await startBench('mgmt');
  writeNets(GW, [
    {
      id: 'hil_corp',
      radio: 'radio0',
      ssid: 'FluxHIL-corp',
      key: null,
      opts: { encryption: 'wpa2', auth_server: '127.0.0.1', auth_secret: 'hil-Secret-1' }
    }
  ]);
  await netsUp(GW, ['hil_corp']);
  const before = benchConfigs();
  const row = await findNetwork(page, AP, 'FluxHIL-corp');
  await expect(row).toContainText('not supported');
  await row.click();
  await expect(page.locator('.toast-msg').filter({ hasText: /802\.1X.*cannot be joined/ })).toBeVisible();
  await expect(page.locator('.main').getByPlaceholder('Wi-Fi password')).toHaveCount(0);
  expect(before4(before)).toEqual([]);
  expect(uciChanges(AP)).toBe('');
  ok('EXT-01', 'a network whose security is not supported is refused with the reason');
});

test('@mutate @risky @xext EXT-02 a wrong password: said, Revert, and undone without Keep', async ({ page }) => {
  test.setTimeout(1_200_000);
  await startBench('mgmt');
  await startUpstream(GW, { radio: 'radio0', net: NET });
  const before = benchConfigs();
  const said = await join(page, await findNetwork(page, AP, UP.ssid), 'hil-Wrong-0000');
  expect(said).toMatch(/password may be wrong/);
  await rollback(page)
    .getByRole('button', { name: /^Revert/ })
    .click();
  await expect(page.locator('.toast-msg').filter({ hasText: 'Previous Wi-Fi settings restored' })).toBeVisible({
    timeout: 60_000
  });
  expect(await waitFor(() => before4(before).length === 0, 60_000), 'settings as before').toBe(true);
  await netsUp(AP, ['hil_own0', 'hil_own1']);
  ok('EXT-02', 'a wrong password: the page says so and Revert restores the settings');

  await join(page, await findNetwork(page, AP, UP.ssid), 'hil-Wrong-0000');
  expect(before4(before).length, 'active while it waits').toBeGreaterThan(0);
  await page.goto('about:blank'); // nobody is there
  expect(await waitFor(() => before4(before).length === 0, 240_000, 5000), 'undone by the router').toBe(true);
  await netsUp(AP, ['hil_own0', 'hil_own1']);
  ok('EXT-02', 'not kept: every setting as before by itself');
});

test('@mutate @risky @xext EXT-02 EXT-03 the upstream goes away, comes back and changes its channel', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await startBench('mgmt', 28);
  await startUpstream(GW, { radio: 'radio0', net: NET });
  await join(page, await findNetwork(page, AP, UP.ssid), UP.key);
  await keepChanges(page, 120_000);
  await netsUp(AP, ['hil_own0', 'hil_own1']);
  await page.goto('about:blank'); // from here on the router is alone

  upstreamOff(GW, true);
  expect(await waitFor(() => !uplinkUp(), 90_000), 'the uplink is gone').toBe(true);
  expect(await waitFor(heard, 150_000, 5000), 'the own network is on the air without the upstream').toBe(true);
  await new Promise((r) => setTimeout(r, 120_000));
  expect(await waitFor(heard, 30_000, 5000), 'and still is after two more minutes').toBe(true);
  expect(netOnAir(AP, 'hil_own1'), '5 GHz too').not.toBeNull();
  ok('EXT-02', 'the upstream is gone: own networks come back on the air');
  upstreamOff(GW, false);
  await netsUp(GW, [UP.id]);
  expect(await waitFor(() => uplinkUp() && onlineOver(AP, wwan(AP).l3_device!), 180_000, 4000), 'online again').toBe(
    true
  );
  ok('EXT-02', 'the upstream is back: connected again without help');

  const now = Number(uciGet(GW, 'wireless.radio0.channel'));
  const next = now === 6 ? 11 : 6;
  sh(GW, `uci set wireless.radio0.channel=${next}; uci commit wireless; wifi reload`);
  const there = () =>
    sh(GW, `iw dev ${netOnAir(GW, UP.id)?.dev ?? 'none'} info 2>/dev/null; true`).includes(`channel ${next} (`);
  expect(await waitFor(there, 60_000), 'the upstream is on its new channel').toBe(true);
  const t0 = Date.now();
  const airs = () => {
    const own = netOnAir(AP, 'hil_own0');
    return own !== null && sh(AP, `iw dev ${own.dev} info`).includes(`channel ${next} (`);
  };
  const quick = await waitFor(airs, 180_000, 1000);
  const took = Math.round((Date.now() - t0) / 1000);
  console.log(`EXT-03 own network on channel ${next} after ${took} s`);
  expect(quick && (await waitFor(() => heard(next), 20_000)), 'the own network follows').toBe(true);
  ok('EXT-03', 'the own network on that radio follows to the new channel');
  expect(await waitFor(() => uplinkUp() && onlineOver(AP, wwan(AP).l3_device!), 180_000, 4000), 'online again').toBe(
    true
  );
  ok('EXT-03', 'the uplink is back after the upstream changed its channel');
  await signIn(page, AP);
  await openRoute(page, 'channel-scanner');
  await expect(page.locator('.main').getByRole('tab', { name: `2.4 GHz (now: ${next})` })).toBeVisible({
    timeout: 90_000
  });
  ok('EXT-03', 'the page shows the channel that runs');
  expect(took, 'seconds until the own network was on the air again').toBeLessThanOrEqual(40);
  ok('EXT-03', 'the own network is on the air again within 40 s');
});

test('@mutate @risky @xext EXT-04 WAN cable and Wi-Fi uplink together: the cable first, Wi-Fi when it is pulled', async ({
  page
}) => {
  test.setTimeout(900_000);
  await startBench('wan');
  await startUpstream(GW, { radio: 'radio0', net: NET });
  await join(page, await findNetwork(page, AP, UP.ssid), UP.key);
  await keepChanges(page, 120_000);
  expect(uplinkUp()).toBe(true);
  const way = () => /dev (\S+)/.exec(sh(AP, 'ip route get 1.1.1.1'))![1]!;
  await new Promise((r) => setTimeout(r, 5000));
  expect(way(), 'with both, the cable carries the internet').toBe('lan1');
  expect(onlineOver(AP, 'lan1')).toBe(true);
  ok('EXT-04', 'cable and Wi-Fi together: the cable carries the internet');

  // The cable is also the way of this test: R2 pulls it, takes notes for itself and puts it back.
  sh(
    AP,
    `cat > /tmp/hil-bench/pull.sh <<'EOF'
ip link set lan1 down
i=0; while [ $i -lt 20 ]; do
  echo "$(ip route get 1.1.1.1 2>/dev/null | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p') $(ping -c 1 -W 2 1.1.1.1 >/dev/null 2>&1 && echo ok || echo no)"
  sleep 2; i=$((i+1))
done > /tmp/hil-bench/pull.txt
ip link set lan1 up
echo end >> /tmp/hil-bench/pull.txt
EOF
(sh /tmp/hil-bench/pull.sh >/dev/null 2>&1 &)`
  );
  await new Promise((r) => setTimeout(r, 40_000));
  const notes = () => (reachable(AP) ? sh(AP, 'cat /tmp/hil-bench/pull.txt').split('\n') : []);
  expect(await waitFor(() => notes().at(-1) === 'end', 120_000, 3000), 'the cable is back').toBe(true);
  const looks = notes();
  console.log(`EXT-04 without the cable: ${looks.join(' | ')}`);
  const last = looks.slice(-6, -1);
  expect(last, 'the last looks without the cable').toHaveLength(5);
  for (const l of last) expect(l).toBe(`${wwan(AP).l3_device} ok`);
  ok('EXT-04', 'the cable is pulled: the Wi-Fi uplink takes over');
  expect(await waitFor(() => way() === 'lan1' && onlineOver(AP, 'lan1'), 60_000), 'the cable carries it again').toBe(
    true
  );
  ok('EXT-04', 'the cable is back: it carries the internet again');
  expect(trySh(GW, `ping -c 1 -W 1 ${AP_NEW} >/dev/null 2>&1 && echo used`)).toBeNull();
});
