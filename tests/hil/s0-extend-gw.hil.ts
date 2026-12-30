// Extend Wi-Fi and the Wi-Fi uplink on the Gateway (R1): EXT-01..03 and UP1. R1 is offline for a minute or two at a time;
// it is managed over its LAN, so the way to it never depends on this. The owner's upstream Wi-Fi is only joined, never
// changed: where the upstream itself must move or restart, a test network of R2 takes its place.
import { test, expect } from '@playwright/test';
import { scanFrom } from './lib/autoChannelScript';
import { putBoth, takeBoth, type Both } from './lib/both';
import { COLUMN } from './lib/dut';
import { findNetwork, join, networkRow, onlineOver, rollback, uplinkSection, wwan, wwanAddress } from './lib/extend';
import { joinLan, type LanDevice } from './lib/lanDevice';
import { proof } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, mainWifi, sh, uciChanges, uciGet, waitFor } from './lib/router';
import { netOnAir, netsUp, writeNets } from './lib/testNets';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { UP, startUpstream, upstreamOff } from './lib/upstream';

const NET = '192.168.88';
let before: Both;
let device: LanDevice | undefined;
test.beforeAll(() => test.skip(COLUMN !== 'gw', 'Gateway rows'));
test.beforeEach(() => {
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
  before = takeBoth();
  expect(online(), 'R1 is online over its Wi-Fi uplink').toBe(true);
});
test.afterEach(async () => {
  await device?.stop();
  device = undefined;
  putBoth(before);
  for (const ip of [GW, AP])
    sh(
      ip,
      '[ ! -e /sys/class/net/br-hilmain ] || { /etc/init.d/network reload; ip link del br-hilmain 2>/dev/null; }; true'
    );
  expect(await waitFor(online, 180_000, 4000), 'R1 online as before').toBe(true);
});

const online = () => {
  const dev = wwan(GW).l3_device;
  return Boolean(dev) && onlineOver(GW, dev!);
};
const ownNets = () => ['radio0', 'radio1'].map((r) => mainWifi(GW, r).replace('wireless.', ''));
const same = () => changedConfigs(before[GW]!, configSnapshot(GW)).length === 0;
/** The owner's upstream, read from the router: never written down or printed here. */
const upstream = () => {
  const s = `wireless.${uplinkSection(GW)}`;
  const band = uciGet(GW, `wireless.${uciGet(GW, `${s}.device`)}.band`) === '2g' ? '2.4 GHz' : '5 GHz';
  return { section: s, ssid: uciGet(GW, `${s}.ssid`), key: uciGet(GW, `${s}.key`), band };
};
/** R2 hears R1's own network on this radio. */
const heardByR2 = (radio: 0 | 1, channel?: number) =>
  scanFrom(AP, `phy${radio}-ap0`).some(
    (n) => n.bssid === netOnAir(GW, ownNets()[radio]!)?.mac && (channel === undefined || n.channel === channel)
  );

test('@mutate @extgw EXT-01 the Gateway joins its upstream again on the page', async ({ page }) => {
  test.setTimeout(900_000);
  const up = upstream();
  const row = await findNetwork(page, GW, up.ssid, up.band);
  expect(await row.locator('.sig i.on').count(), 'its signal is shown').toBeGreaterThan(0);
  const said = await join(page, row, up.key);
  expect(said, 'no warning').not.toMatch(/has not got an address/);
  await keepChanges(page, 120_000);
  await expect(page.locator('.main').getByRole('heading', { name: /^Connected to / })).toBeVisible({ timeout: 60_000 });
  expect(uciGet(GW, `${up.section}.ssid`) === up.ssid, 'the same upstream').toBe(true);
  proof('EXT-01', 'the network is listed with its signal and joined with the password');
  const s = wwan(GW);
  expect(wwanAddress(GW)).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  expect(
    s.route?.some((r) => r.target === '0.0.0.0'),
    'default route'
  ).toBe(true);
  proof('EXT-01', 'the uplink has an address and a default route');
  await netsUp(GW, ownNets());
  expect(online(), 'the router is online').toBe(true);
  device = await joinLan('02:00:5e:44:55:67', 300);
  expect(device.online(), 'a device of the LAN is online').toBe(true);
  proof('EXT-01', 'internet over it for the router and a LAN client');
  await device.stop();
  device = undefined;
  for (const radio of [0, 1] as const)
    expect(await waitFor(() => heardByR2(radio), 90_000, 6000), `R2 hears radio${radio}`).toBe(true);
  proof('EXT-01', 'own networks stay on the air on every band');
});

test('@mutate @extgw EXT-01 a network with a security that cannot be joined is refused', async ({ page }) => {
  test.setTimeout(600_000);
  writeNets(AP, [
    {
      id: 'hil_corp',
      radio: 'radio0',
      ssid: 'FluxHIL-corp',
      key: null,
      opts: { encryption: 'wpa2', auth_server: '127.0.0.1', auth_secret: 'hil-Secret-1' }
    }
  ]);
  await netsUp(AP, ['hil_corp']);
  const row = await findNetwork(page, GW, 'FluxHIL-corp');
  await expect(row).toContainText('not supported');
  await row.click();
  await expect(page.locator('.toast-msg').filter({ hasText: /802\.1X.*cannot be joined/ })).toBeVisible();
  await expect(page.locator('.main').getByPlaceholder('Wi-Fi password')).toHaveCount(0);
  expect(same(), 'nothing written').toBe(true);
  expect(uciChanges(GW)).toBe('');
  proof('EXT-01', 'a network whose security is not supported is refused with the reason');
});

test('@extgw EXT-01 a freshly opened page shows the uplink', async ({ page }) => {
  test.setTimeout(300_000);
  const up = upstream();
  await signIn(page, GW);
  await openRoute(page, 'connection-vlan');
  await expect(page.locator('.main'), 'Connection shows the uplink').toContainText(wwanAddress(GW), {
    timeout: 60_000
  });
  await openRoute(page, 'extend-wi-fi');
  await expect(networkRow(page, up.ssid), 'nothing scanned yet').toHaveCount(0);
  await page.waitForTimeout(5000);
  const text = await page.locator('.main').innerText();
  expect(text.includes(up.ssid), 'Extend Wi-Fi names the network it is connected to').toBe(true);
  proof('EXT-01', 'after a reload the page and Connection show the uplink');
});

test('@mutate @extgw EXT-02 a wrong password: said, Revert, and undone without Keep', async ({ page }) => {
  test.setTimeout(1_200_000);
  const up = upstream();
  const said = await join(page, await findNetwork(page, GW, up.ssid, up.band), 'hil-Wrong-0000');
  expect(said).toMatch(/password may be wrong/);
  await rollback(page)
    .getByRole('button', { name: /^Revert/ })
    .click();
  await expect(page.locator('.toast-msg').filter({ hasText: 'Previous Wi-Fi settings restored' })).toBeVisible({
    timeout: 60_000
  });
  expect(await waitFor(same, 60_000), 'settings as before').toBe(true);
  expect(await waitFor(online, 180_000, 4000), 'online again').toBe(true);
  proof('EXT-02', 'a wrong password: the page says so and Revert restores the settings');

  await join(page, await findNetwork(page, GW, up.ssid, up.band), 'hil-Wrong-0000');
  expect(same(), 'active while it waits').toBe(false);
  await page.goto('about:blank');
  expect(await waitFor(same, 240_000, 5000), 'undone by the router').toBe(true);
  expect(await waitFor(online, 180_000, 4000), 'online again').toBe(true);
  await netsUp(GW, ownNets());
  proof('EXT-02', 'not kept: every setting as before by itself');
  // The rolled back change waits in the session of the page that is gone.
  sh(
    GW,
    'for d in /var/run/rpcd/uci-*; do [ -d "$d" ] && grep -qs \'hil-Wrong-0000\' "$d"/wireless && rm -rf "$d"; done; true'
  );
});

test('@mutate @extgw EXT-02 EXT-03 R2 as the upstream: it goes away, comes back and changes its channel', async ({
  page
}) => {
  test.setTimeout(1_800_000);
  await startUpstream(AP, { radio: 'radio1', net: NET });
  const joined = () => wwanAddress(GW).startsWith(`${NET}.`);
  await join(page, await findNetwork(page, GW, UP.ssid, '5 GHz'), UP.key);
  await keepChanges(page, 120_000);
  expect(joined(), 'R1 is connected to R2').toBe(true);
  await netsUp(GW, ownNets());
  await page.goto('about:blank');

  upstreamOff(AP, true);
  expect(await waitFor(() => !joined(), 90_000), 'the uplink is gone').toBe(true);
  expect(await waitFor(() => heardByR2(1), 150_000, 6000), 'own 5 GHz network without the upstream').toBe(true);
  await new Promise((r) => setTimeout(r, 120_000));
  for (const radio of [0, 1] as const)
    expect(await waitFor(() => heardByR2(radio), 40_000, 6000), `radio${radio} two minutes later`).toBe(true);
  proof('EXT-02', 'the upstream is gone: own networks come back on the air');
  upstreamOff(AP, false);
  await netsUp(AP, [UP.id]);
  const reaches = () => joined() && sh(GW, `ping -c 1 -W 2 ${NET}.1 >/dev/null 2>&1 && echo ok || echo no`) === 'ok';
  expect(await waitFor(reaches, 180_000, 4000), 'connected again').toBe(true);
  proof('EXT-02', 'the upstream is back: connected again without help');

  const low = Number(uciGet(AP, 'wireless.radio1.channel')) < 100;
  const next = low ? 149 : 36;
  sh(AP, `uci set wireless.radio1.channel=${next}; uci commit wireless; wifi reload`);
  // Next to other networks an 80 MHz radio may use another 20 MHz of the same block as its main channel.
  const inBlock = (ch: number) => ch >= next && ch < next + 16;
  const chan = (ip: string, sec: string) => {
    const n = netOnAir(ip, sec);
    return n ? Number(/channel (\d+)/.exec(sh(ip, `iw dev ${n.dev} info`))?.[1] ?? 0) : 0;
  };
  expect(await waitFor(() => inBlock(chan(AP, UP.id)), 90_000), 'the upstream is on its new channel').toBe(true);
  const t0 = Date.now();
  const main5 = ownNets()[1]!;
  const follows = await waitFor(() => inBlock(chan(GW, main5)), 180_000, 1000);
  const took = Math.round((Date.now() - t0) / 1000);
  console.log(`EXT-03 R1 follows after ${took} s`);
  expect(follows && (await waitFor(() => heardByR2(1), 30_000, 5000)), 'the own network follows').toBe(true);
  proof('EXT-03', 'the own network on that radio follows to the new channel');
  expect(await waitFor(reaches, 180_000, 4000), 'the uplink is back').toBe(true);
  proof('EXT-03', 'the uplink is back after the upstream changed its channel');
  await signIn(page, GW);
  await openRoute(page, 'channel-scanner');
  await expect(
    page.locator('.main').getByRole('tab', { name: `5 GHz (now: ${chan(GW, main5)})`, exact: true })
  ).toBeVisible({ timeout: 90_000 });
  proof('EXT-03', 'the page shows the channel that runs');
  expect(took, 'seconds until the own network was on the air again').toBeLessThanOrEqual(40);
  proof('EXT-03', 'the own network is on the air again within 40 s');
});

/** Lines of the router's own repair since `mark`. */
const repairs = (mark: string) =>
  Number(sh(GW, `logread | sed -n '/${mark}/,$p' | grep -c 'HW-22: wwan was left'; true`));
const mark = () => {
  const m = `hil-up1-${Date.now()}`;
  sh(GW, `rm -f /tmp/flux-uplink-wwan; logger ${m}`);
  return m;
};
test('@mutate @up1 UP1 the Wi-Fi uplink comes back without a browser: a change, its rollback, a restart of the upstream', async () => {
  test.setTimeout(1_200_000);
  const settled = (ms = 75_000) => new Promise((r) => setTimeout(r, ms)); // the watcher looks for a minute
  let m = mark();
  sh(GW, 'uci set network.wwan.mtu=1400; uci commit network; reload_config');
  await new Promise((r) => setTimeout(r, 5000));
  expect(await waitFor(online, 75_000), 'online again after a change over SSH').toBe(true);
  await settled();
  expect(sh(GW, `cat /sys/class/net/${wwan(GW).l3_device}/mtu`)).toBe('1400');
  const afterChange = repairs(m);
  expect(online()).toBe(true);
  proof('UP1', 'a change of the uplink over SSH: online again without a browser');

  // The same change over rpcd, as a page makes it, and nobody keeps it.
  m = mark();
  const sid = sh(
    GW,
    `ubus call session login '{"username":"root","password":""}' | jsonfilter -e '@.ubus_rpc_session'`
  );
  expect(sid).toMatch(/^[0-9a-f]{32}$/);
  try {
    sh(
      GW,
      `ubus call uci set '{"config":"network","section":"wwan","values":{"mtu":"1380"},"ubus_rpc_session":"${sid}"}'`
    );
    sh(GW, `ubus call uci apply '{"rollback":true,"timeout":30,"ubus_rpc_session":"${sid}"}'`);
    expect(uciGet(GW, 'network.wwan.mtu')).toBe('1380');
    expect(await waitFor(() => uciGet(GW, 'network.wwan.mtu') === '1400', 60_000), 'rolled back').toBe(true);
  } finally {
    sh(GW, `ubus call session destroy '{"ubus_rpc_session":"${sid}"}'; rm -rf /var/run/rpcd/uci-${sid}`);
  }
  await new Promise((r) => setTimeout(r, 5000));
  expect(await waitFor(online, 75_000), 'online again after the rollback').toBe(true);
  await settled();
  const afterRollback = repairs(m);
  expect(online()).toBe(true);
  proof('UP1', 'a rollback of that change: online again without a browser');

  // R2 as the upstream, because the owner's cannot be restarted.
  await startUpstream(AP, { radio: 'radio1', net: NET });
  const s = upstream().section;
  sh(
    GW,
    `uci set ${s}.ssid='${UP.ssid}'; uci set ${s}.key='${UP.key}'; uci set ${s}.encryption=psk2; uci -q delete ${s}.bssid; uci commit wireless; wifi reload; true`
  );
  const reaches = () =>
    wwanAddress(GW).startsWith(`${NET}.`) &&
    sh(GW, `ping -c 1 -W 2 ${NET}.1 >/dev/null 2>&1 && echo ok || echo no`) === 'ok';
  expect(await waitFor(reaches, 180_000, 4000), 'connected to R2').toBe(true);
  m = mark();
  upstreamOff(AP, true);
  await new Promise((r) => setTimeout(r, 60_000));
  expect(reaches(), 'gone meanwhile').toBe(false);
  upstreamOff(AP, false);
  await netsUp(AP, [UP.id]);
  expect(await waitFor(reaches, 75_000), 'connected again after the restart').toBe(true);
  await settled();
  const afterRestart = repairs(m);
  proof('UP1', 'the upstream restarts: online again without a browser');

  // An event without a fault: the uplink is up, so nobody touches it.
  m = mark();
  const uptime = () => (JSON.parse(sh(GW, 'ubus call network.interface.wwan status')) as { uptime: number }).uptime;
  const t0 = uptime();
  sh(GW, 'ACTION=ifdown INTERFACE=wwan sh /etc/hotplug.d/iface/97-flux-uplink');
  await settled();
  console.log(
    `UP1 repairs: change ${afterChange}, rollback ${afterRollback}, restart ${afterRestart}, no fault ${repairs(m)}`
  );
  for (const n of [afterChange, afterRollback, afterRestart]) expect(n, 'repairs per fault').toBeLessThanOrEqual(1);
  expect(afterChange + afterRollback, 'the fault was there and was repaired by the router').toBeGreaterThan(0);
  expect(repairs(m), 'no repair without a fault').toBe(0);
  expect(uptime(), 'the uplink was not restarted').toBeGreaterThan(t0 + 60);
  proof('UP1', 'one repair per fault in the log, none when nothing is wrong');
});
