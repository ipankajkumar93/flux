// Guest and IoT Wi-Fi beyond create and delete (s0-writes-guest, s0-iot): the range Flux picks and a clash, the
// controls of one band, a guest online while the network is deleted, and IoT switched to local only.
// GUEST-02 | GUEST-05 | GUEST-06 | IOT-06. Gateway column; R2 is the client.
import { execFileSync } from 'node:child_process';
import { test, expect, type Page } from '@playwright/test';
import { qrSvgData, wifiQrPayload } from '../../src/lib/qr';
import { DUT, ON_AP, PEER, expectColumn, rowId } from './lib/dut';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot, sh, restoreConfigs, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { cleanupProbe, probeWifi, probeWifiHeld } from './lib/wifiClient';

test.skip(ON_AP, 'Gateway rows');
test.describe.configure({ mode: 'serial' });

const main = (page: Page) => page.locator('.main');
let before: Record<string, string> = {};

test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  expect([uciGet(DUT, 'network.guest'), uciGet(DUT, 'network.iot')], 'no guest or IoT network yet').toEqual(['', '']);
  before = configSnapshot(DUT);
});
test.afterAll(() => {
  cleanupProbe(PEER);
  const left = restoreConfigs(DUT, before);
  if (left.length) console.log(`guest-more afterAll: ${left.join(', ')} put back`);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});

/** The Wi-Fi section of network `net` on the 2.4 GHz radio. */
const section24 = (net: string) => {
  const all = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='${net}'$/\\1/p"`);
  const id = all.split('\n').find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0');
  expect(id, `a ${net} Wi-Fi on 2.4 GHz`).toBeTruthy();
  return id!;
};
const onAir = (ssid: string) => Number(sh(DUT, `iw dev | grep -c 'ssid ${ssid}$' || true`));
const net24 = (ip: string) => ip.split('.').slice(0, 3).join('.');
const card24 = (page: Page) => main(page).locator('.cardgrid > *').filter({ hasText: '2.4 GHz' });

/** Deletes the network with its IP range; the four configs must be as before. */
async function deleteNet(page: Page, dialog: string, button: string) {
  await main(page).getByRole('button', { name: 'Delete SSID' }).first().click();
  const dlg = page.getByRole('dialog', { name: dialog });
  await dlg.getByRole('checkbox').check();
  await dlg.getByRole('button', { name: button }).click();
  await keepChanges(page, 120_000);
  expect(uciChanges(DUT)).toBe('');
  expect(changedConfigs(before, configSnapshot(DUT)), 'config files as before').toEqual([]);
}

test(`@mutate @gmore ${rowId('GUEST-05')} Guest on one band: 2.4 GHz off and on, new password, QR code`, async ({
  page
}) => {
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await main(page).getByRole('button', { name: 'Create guest network' }).click();
  await keepChanges(page, 120_000);
  const sec = section24('guest');
  const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
  const oldKey = uciGet(DUT, `wireless.${sec}.key`);
  const bands = Number(sh(DUT, 'uci show wireless | grep -c "network=\'guest\'"'));
  expect(await waitFor(() => onAir(ssid) === bands, 60_000), `${ssid} on every band`).toBe(true);
  const card = card24(page);
  const apply = card.getByRole('button', { name: 'Apply', exact: true });
  const toggle = card.getByRole('checkbox', { name: /^Guest Wi-Fi on 2\.4 GHz/ });

  await expect(toggle).toBeEnabled({ timeout: 20_000 });
  await toggle.uncheck({ force: true });
  await apply.click();
  await keepChanges(page, 120_000);
  expect(uciGet(DUT, `wireless.${sec}.disabled`)).toBe('1');
  expect(await waitFor(() => onAir(ssid) === bands - 1, 60_000), 'only the 2.4 GHz name is gone').toBe(true);
  proof('GUEST-05', 'off on one band: only that name is gone');

  const key = `Hil-Guest-9${Date.now().toString(36)}`;
  await expect(toggle).toBeEnabled({ timeout: 20_000 });
  await toggle.check({ force: true });
  await card.locator('.pw-wrap input').fill(key);
  await apply.click();
  await keepChanges(page, 120_000);
  expect(uciGet(DUT, `wireless.${sec}.key`) === key, 'the new password is saved').toBe(true);
  expect(await waitFor(() => onAir(ssid) === bands, 60_000), 'back on every band').toBe(true);

  const bssid = sh(DUT, `iw dev | awk '/Interface/{i=$2} /addr/{a=$2} /ssid ${ssid}$/{print i, a}'`)
    .split('\n')
    .find((l) => l.startsWith('phy0'))!
    .split(' ')[1]!;
  expect(probeWifi(PEER, 'phy0', ssid, oldKey, 'psk', false, bssid).joined, 'the old password').toBe(false);
  const j = probeWifi(PEER, 'phy0', ssid, key, 'psk', true, bssid);
  expect(j.joined, `the new password\n${j.detail}`).toBe(true);
  expect(net24(j.lease)).toBe(net24(uciGet(DUT, 'network.guest.ipaddr')));
  proof('GUEST-05', 'new password: the old one is refused, the new one joins');

  await card.getByRole('button', { name: 'Share QR Code' }).click();
  const qr = page.getByRole('dialog', { name: 'Guest Wi-Fi QR Code' });
  await expect(qr.getByRole('img', { name: `Guest Wi-Fi QR code for ${ssid}` })).toBeVisible();
  await expect(qr).toContainText(ssid);
  const want = qrSvgData(wifiQrPayload(ssid, key, uciGet(DUT, `wireless.${sec}.encryption`)))!.path;
  const drawn = await qr.locator('svg[role=img] path').evaluateAll((ps) => ps.map((x) => x.getAttribute('d')));
  expect(drawn.includes(want), 'the code holds the new name and password').toBe(true);
  proof('GUEST-05', 'the QR code holds the new name and password');
  await qr.getByRole('button', { name: 'Done' }).click();
});

test(`@mutate @gmore ${rowId('GUEST-06')} Delete the guest network while a guest is online: the guest is off, the LAN does not notice`, async ({
  page
}) => {
  test.setTimeout(500_000);
  const sec = section24('guest');
  const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
  const mac = '02:00:5e:10:20:30';
  const online = () =>
    sh(
      DUT,
      `for i in $(iw dev | awk '/Interface/{print $2}'); do iw dev $i station dump; done | grep -ci ${mac} || true`
    );
  const guest = probeWifiHeld(PEER, 'phy0', ssid, uciGet(DUT, `wireless.${sec}.key`), 120, mac);
  const done = guest.then(
    (g) => g,
    (e: Error) => e
  );
  try {
    await signIn(page, DUT);
    await openRoute(page, 'guest-wi-fi');
    await expect.poll(online, { timeout: 60_000, message: 'the guest is online' }).toBe('1');
    // Four pings a second from the laptop to the router for the whole delete.
    const log = `/tmp/hil-guest06-${process.pid}.txt`;
    execFileSync('sh', ['-c', `(ping -i 0.25 -w 60 192.168.1.1 > ${log} 2>&1 &)`]);
    await deleteNet(page, 'Delete guest Wi-Fi?', 'Delete guest network');
    expect(online(), 'the guest is off').toBe('0');
    expect(onAir(ssid)).toBe(0);
    expect(sh(DUT, 'ip link show br-guest >/dev/null 2>&1 && echo present || echo gone')).toBe('gone');
    const fw = sh(DUT, 'nft list table inet fw4');
    expect(fw.match(/br-guest|(jump|goto) \w*guest/g) ?? [], 'no live guest rule').toEqual([]);
    expect(sh(DUT, 'cat /var/etc/dnsmasq.conf.*'), 'no guest DHCP range').not.toMatch(/dhcp-range=set:guest/);
    proof('GUEST-06', 'the guest is off and nothing of the network is left');
    execFileSync('sh', ['-c', 'pkill -INT -f "[p]ing -i 0.25 -w 60 192.168.1.1" || true; sleep 1']);
    const stats = execFileSync('sh', ['-c', `tail -3 ${log}; rm -f ${log}`], { encoding: 'utf8' });
    console.log(`GUEST-06 LAN during the delete: ${stats.replace(/\s+/g, ' ')}`);
    const [, sent, got] = /(\d+) packets transmitted, (\d+) received/.exec(stats) ?? [];
    expect(Number(sent), 'pings were sent').toBeGreaterThan(10);
    expect(Number(sent) - Number(got), 'pings lost on the LAN').toBeLessThanOrEqual(1);
    proof('GUEST-06', 'the LAN loses no more than one ping');
  } finally {
    const g = await done;
    if (g instanceof Error) console.log(`GUEST-06 client: ${g.message.slice(0, 200)}`);
    else expect(g.joined || g.lease !== '' || /AUTH:yes/.test(g.detail), `the guest had joined\n${g.detail}`).toBe(true);
  }
});

test(`@mutate @gmore ${rowId('IOT-06')} IoT "Internet access" off: no internet, names still resolve, the admin page stays closed; on again`, async ({
  page
}) => {
  test.setTimeout(700_000);
  await signIn(page, DUT);
  await openRoute(page, 'iot-wi-fi');
  await main(page).getByRole('button', { name: 'Create IoT Wi-Fi' }).click();
  await keepChanges(page, 120_000);
  const sec = section24('iot');
  const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
  const key = uciGet(DUT, `wireless.${sec}.key`);
  const ip = uciGet(DUT, 'network.iot.ipaddr');
  expect(await waitFor(() => onAir(ssid) >= 1, 60_000)).toBe(true);
  const reach = () => {
    const j = probeWifi(PEER, 'phy0', ssid, key, 'psk', true, '', '', {
      internet: '1.1.1.1',
      dns: ip,
      web: ip,
      lanhost: '192.168.1.132'
    });
    expect(net24(j.lease), j.detail).toBe(net24(ip));
    return j.reach;
  };
  const setInternet = async (on: boolean) => {
    const box = main(page).getByRole('checkbox', { name: 'Internet access', exact: true });
    await expect(box).toBeEnabled({ timeout: 20_000 });
    await box.setChecked(on, { force: true });
    await main(page).getByRole('button', { name: 'Apply restrictions' }).click();
    await keepChanges(page, 120_000);
  };
  expect(reach(), 'created with internet').toEqual({ internet: true, dns: true, web: false, lanhost: false });
  await setInternet(false);
  // The settings first, then the firewall, which procd loads a moment after the change.
  const chain = () => sh(DUT, 'nft list chain inet fw4 forward_iot; uci show firewall | grep iot');
  const t0 = Date.now();
  const closed = await waitFor(() => !chain().includes('accept_to_wan'), 20_000, 1000);
  console.log(`IOT-06 off: way out ${closed ? 'gone' : 'still there'} ${Date.now() - t0} ms after Keep`);
  expect(closed, `no way to the uplink: ${chain()}`).toBe(true);
  proof('IOT-06', 'no forwarding to the internet is left in the firewall');
  expect(reach(), 'local only').toEqual({ internet: false, dns: true, web: false, lanhost: false });
  proof('IOT-06', 'the device has no internet');
  proof('IOT-06', 'the device still gets names from the router');
  proof('IOT-06', 'the admin page and the LAN stay closed');
  await setInternet(true);
  expect(reach().internet, 'internet again').toBe(true);
  proof('IOT-06', 'switched on again: internet is back');
  await deleteNet(page, 'Delete IoT Wi-Fi?', 'Delete IoT network');
});

test(`@mutate @gmore ${rowId('GUEST-02')} Guest range: Flux picks a free one; a range the uplink uses is named and moved in one click`, async ({
  page
}) => {
  test.setTimeout(500_000);
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await main(page).getByRole('button', { name: 'Create guest network' }).click();
  await keepChanges(page, 120_000);
  const own = uciGet(DUT, 'network.guest.ipaddr');
  const others = sh(DUT, "ip -4 -o addr show | grep -v br-guest | awk '{print $4}'").split('\n').map(net24);
  console.log(`GUEST-02 guest ${own}, other networks ${others.join(' ')}`);
  expect(others, 'a range of its own').not.toContain(net24(own));
  proof('GUEST-02', 'the range Flux picks is used by nothing else');

  // The uplink's range, only in the file (never applied): what an owner has after the ISP router was changed.
  const uplink = sh(DUT, "ip -4 route get 1.1.1.1 | sed -n 's/.* src \\([0-9.]*\\).*/\\1/p'").trim();
  const clash = `${net24(uplink)}.254`;
  sh(DUT, `uci set network.guest.ipaddr=${clash}; uci commit network`);
  await page.reload();
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  const notice = main(page).locator('.notice', { hasText: 'Subnet conflict' });
  await expect(notice, 'the clash is named').toContainText(clash);
  console.log(`GUEST-02 notice: ${(await notice.innerText()).replace(/\s+/g, ' ')}`);
  await notice.getByRole('button', { name: /^Move to / }).click();
  await keepChanges(page, 120_000);
  const moved = uciGet(DUT, 'network.guest.ipaddr');
  expect(others, 'moved to a free range').not.toContain(net24(moved));
  expect(await waitFor(() => sh(DUT, 'ip -4 -o addr show dev br-guest').includes(moved), 30_000), 'live').toBe(true);
  await expect(main(page).locator('.notice', { hasText: 'Subnet conflict' })).toHaveCount(0);
  expect(trySh(DUT, 'ping -c1 -W3 1.1.1.1 >/dev/null && echo ok'), 'the uplink is not touched').toBe('ok');
  proof('GUEST-02', 'the uplink uses the same range: named, and moved in one click');
  // HW-74: the move is a network-only change, and OpenWrt leaves the 5 GHz name silent after it.
  const names = Number(sh(DUT, 'uci show wireless | grep -c "network=\'guest\'"'));
  expect(
    await waitFor(() => onAir(uciGet(DUT, `wireless.${section24('guest')}.ssid`)) === names, 90_000),
    'the guest name is on air on every band'
  ).toBe(true);
  proof('GUEST-02', 'after the move the guest name is on air on every band');
});
