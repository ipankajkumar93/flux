// Guest and IoT networks of the Gateway at its Adopted AP: the switch, what follows a change, a way that is blocked, a
// restart, and no cable (GUEST-04, 08..11, 15, IOT-05, 07, BHL-10). Devices at the access point: x-guest-iot-ap. The
// settings an access point takes, and every way in for a guest: scripts/test/ap-nets-checks.sh (container).
import { test, expect, type Page } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { ON_AP, apBssidOf } from './lib/dut';
import { apName, letItExpire, needMode, putLab, takeLab, type Lab } from './lib/manage';
import { KINDS, makeNet, onAirAt, type Kind, type OwnNet } from './lib/ownNet';
import { proofBoth } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { backOnCable, endLink, linkedWithoutCable, pullCable, withLink } from './lib/wirelessLink';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let lab: Lab | undefined;
test.beforeEach(() => {
  needMode('adopt');
  lab = takeLab();
  for (const id of ['guest', 'iot']) expect(uciGet(GW, `network.${id}`), `no ${id} network yet`).toBe('');
});
test.afterEach(async () => {
  test.setTimeout(900_000);
  if (lab) putLab(lab);
  lab = undefined;
  expect(await waitFor(() => own() === '', 60_000), 'nothing of these networks is left at the access point').toBe(true);
});

const card = (page: Page) => page.locator('.main section.panel', { hasText: 'Broadcast on access points' }).first();
const share = (page: Page) => card(page).getByRole('checkbox', { name: 'Broadcast on access points' });
const entry = (page: Page) => card(page).locator('.share-list tbody tr', { hasText: apName() });
const click = (page: Page) => card(page).locator('label.toggle').click();
/** Everything of these networks in the settings of the access point. */
const own = () => sh(AP, "uci show network | grep flux_net_; uci show wireless | grep flux_net_; true");
const says = () => sh(AP, "ubus call flux.mesh status | jsonfilter -e '@.nets'; true").trim();
/** On the air, or off, at the access point within the time. */
const airAt = (ssid: string, there: boolean, ms = 120_000) =>
  waitFor(() => (apBssidOf(AP, ssid) !== '') === there, ms, 3000);

async function start(page: Page, kind: Kind): Promise<OwnNet> {
  await signIn(page, GW);
  await signInToAp(page);
  const net = await makeNet(page, kind);
  expect(await onAirAt(AP, net), `${net.ssid} is on the air at the access point`).not.toBe('');
  return net;
}

for (const kind of ['guest', 'iot'] as Kind[]) {
  const { row, name } = KINDS[kind];
  test(`@mutate @netsap ${row} a new ${name} is on the air at the access point`, async ({ page }) => {
    test.setTimeout(600_000);
    await start(page, kind);
    if (kind === 'guest') proofBoth('GUEST-04', 'the guest network of the Gateway is on the air at the access point');
    else proofBoth('IOT-05', 'the IoT network of the Gateway is on the air at the access point');
    await expect(share(page)).toBeChecked();
    await expect(entry(page)).toContainText('On the air', { timeout: 60_000 });
    expect(says()).toBe(`${kind}:ok`);
    if (kind === 'guest') proofBoth('GUEST-04', 'the page names the access point with the state it reports itself');
    else proofBoth('IOT-05', 'the page names the access point with the state it reports itself');
    // The same settings on both routers; IoT devices do not cope with 802.11r.
    const sec = (ip: string) =>
      sh(ip, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.ssid=.*\\(Guest\\|IoT\\).*/\\1/p" | head -1`);
    const get = (ip: string, o: string) => uciGet(ip, `wireless.${sec(ip)}.${o}`);
    for (const o of ['ssid', 'key', 'encryption'])
      expect(get(AP, o) === get(GW, o), `${o} is the same on both`).toBe(true);
    if (kind === 'iot') {
      for (const ip of [GW, AP]) expect(get(ip, 'ieee80211r'), `no 802.11r on ${ip}`).toMatch(/^0?$/);
      proofBoth('IOT-07', '802.11r is off for IoT on both routers');
    } else for (const ip of [GW, AP]) expect(get(ip, 'ieee80211r'), `802.11r on ${ip}`).toBe('1');
    // An access point only passes them on: no address, no DHCP, and the filter in place.
    expect(sh(AP, `ip -o addr show dev br-fx-${kind} | grep -c inet; true`), 'no address in this network').toBe('0');
    expect(sh(AP, 'nft list table inet flux_ap_nets'), 'its filter').toContain('iifname "br-fx-*" drop');
    expect(uciGet(AP, `dhcp.${kind}`)).toBe('');
    if (kind === 'guest')
      proofBoth('GUEST-11', 'the access point has no address and no DHCP in the guest network, and its filter is loaded');
  });
}

test('@mutate @netsap GUEST-08 The switch: off, stays off, not kept, on', async ({ page }) => {
  test.setTimeout(900_000);
  const net = await start(page, 'guest');
  expect(uciGet(GW, 'network.flux_share_guest'), 'made with the network').toBe('device');
  proofBoth('GUEST-08', 'a new network is switched on for the access points by itself');

  await click(page);
  await keepChanges(page, 120_000);
  expect(await airAt(net.ssid, false), 'gone from the access point').toBe(true);
  expect(await waitFor(() => own() === '', 60_000), 'and from its settings').toBe(true);
  expect(apBssidOf(GW, net.ssid), 'still on the air at the Gateway').not.toBe('');
  expect(sh(GW, 'uci show network | grep flux_share_; true')).toBe('');
  expect(sh(GW, "uci show wireless | grep -E \"network='guest'\" -c")).not.toBe('0');
  proofBoth('GUEST-08', 'off: gone from the access point and from the settings, still on the air at the Gateway');

  // Exactly what a network of an older Flux looks like. A sync must not bring it to the access point.
  await openRoute(page, 'overview');
  await openRoute(page, 'guest-wi-fi');
  await expect(share(page)).not.toBeChecked();
  await expect(card(page)).toContainText(`Now only this router broadcasts it, not ${apName()}`);
  await page.waitForTimeout(30_000);
  expect(own()).toBe('');
  proofBoth('GUEST-08', 'a network without the switch stays on the Gateway only until somebody turns it on');

  const before = configSnapshot(GW);
  const apBefore = configSnapshot(AP);
  await click(page);
  await letItExpire(page, before, GW);
  expect(changedConfigs(apBefore, configSnapshot(AP)), 'the access point was never changed').toEqual([]);
  proofBoth('GUEST-08', 'not kept: the Gateway goes back by itself and the access point was never changed');

  await page.reload();
  await openRoute(page, 'guest-wi-fi');
  await click(page);
  await keepChanges(page, 120_000);
  expect(await airAt(net.ssid, true), 'on the air again').toBe(true);
  proofBoth('GUEST-08', 'on again: it is on the air at the access point');
});

test('@mutate @netsap GUEST-09 Name, password, one band, off, schedule and delete follow', async ({ page }) => {
  test.setTimeout(1_200_000);
  const net = await start(page, 'guest');
  const now = sh(GW, 'date +%H:%M').split(':').map(Number) as [number, number];
  const clock = (min: number) => {
    const t = (now[0] * 60 + now[1] + min + 1440) % 1440;
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  // Quiet hours that begin later than this test needs for the changes before.
  sh(
    GW,
    `uci set flux.hilq=wifisched; uci set flux.hilq.ssid='${net.ssid}'; uci set flux.hilq.enabled=1; uci set flux.hilq.mirror=1; uci set flux.hilq.off_from='${clock(180)}'; uci set flux.hilq.off_to='${clock(300)}'; uci set flux.hilq.days='mon tue wed thu fri sat sun'; uci commit flux`
  );
  const next = `${net.ssid}-hil`;
  const key = 'Hil-New-Guest-9!';
  const cards = page.locator('.main .cardgrid > *').filter({ has: page.getByLabel(/^Network name/) });
  await openRoute(page, 'overview');
  await openRoute(page, 'guest-wi-fi');
  await expect(cards.first(), 'the page has read the guest network').toBeVisible({ timeout: 30_000 });
  const bands = await cards.count();
  for (let i = 0; i < bands; i++) {
    await cards.nth(i).getByLabel(/^Network name/).fill(next);
    await cards.nth(i).getByLabel('Password', { exact: true }).fill(key);
    await cards.nth(i).getByRole('button', { name: 'Apply', exact: true }).click();
    await keepChanges(page, 120_000);
  }
  expect(await airAt(next, true), 'the new name is on the air').toBe(true);
  expect(await airAt(net.ssid, false), 'the old one is gone').toBe(true);
  expect(sh(AP, 'uci show wireless | grep flux_net_ | grep "\\.key="').split('\n').every((l) => l.includes(key))).toBe(
    true
  );
  proofBoth('GUEST-09', 'a new name and password are on the air at the access point, the old ones are gone');

  expect(await waitFor(() => uciGet(GW, 'flux.hilq.ssid') === next, 60_000), 'the schedule has the new name').toBe(true);
  expect(await waitFor(() => uciGet(AP, 'flux.wsgw_hilq.ssid') === next, 60_000), 'and so has its copy').toBe(true);
  sh(AP, `uci set flux.wsgw_hilq.off_from='${clock(-60)}'; uci commit flux`);
  expect(await airAt(next, false, 150_000), 'quiet hours at the access point').toBe(true);
  sh(AP, `uci set flux.wsgw_hilq.off_from='${clock(180)}'; uci commit flux`);
  expect(await airAt(next, true, 150_000), 'and after them').toBe(true);
  proofBoth('GUEST-09', 'quiet hours follow the new name and switch the guest network at the access point too');

  const all = page.locator('.main').getByRole('checkbox', { name: 'Enable all guest networks' });
  await openRoute(page, 'overview');
  await openRoute(page, 'guest-wi-fi');
  await all.locator('xpath=ancestor::label').click();
  await keepChanges(page, 120_000);
  expect(await airAt(next, false), 'off at the access point too').toBe(true);
  await all.locator('xpath=ancestor::label').click();
  await keepChanges(page, 120_000);
  expect(await airAt(next, true), 'and on again').toBe(true);
  proofBoth('GUEST-09', 'the network off and on again: the access point follows');

  await page.locator('.main').getByRole('button', { name: 'Delete SSID' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'Delete guest Wi-Fi?' });
  await dlg.getByRole('checkbox').check();
  await dlg.getByRole('button', { name: 'Delete guest network' }).click();
  await keepChanges(page, 120_000);
  expect(await waitFor(() => own() === '', 120_000), 'nothing in its settings').toBe(true);
  expect(await waitFor(() => sh(AP, 'ip link show br-fx-guest >/dev/null 2>&1 && echo there || echo gone') === 'gone', 30_000)).toBe(true);
  expect(sh(AP, 'nft list table inet flux_ap_nets >/dev/null 2>&1 && echo there || echo gone')).toBe('gone');
  proofBoth('GUEST-09', 'deleted: nothing of it is left on the access point');
});

test('@mutate @netsap GUEST-10 GUEST-15 The way to the access point is blocked, and restarts', async ({ page }) => {
  test.setTimeout(1_200_000);
  const net = await start(page, 'guest');
  const lane = `br-lan.${uciGet(GW, 'network.flux_share_guest.vid')}`;
  const restart = (ip: string) => {
    trySh(ip, '(sleep 1; /etc/init.d/network restart) >/dev/null 2>&1 &');
  };
  // A switch in between that drops the tag looks the same from the access point: its questions get no answer.
  sh(GW, `ip link set ${lane} down`);
  try {
    restart(AP);
    // Right after it was switched on: a look that is still going on must not swallow this one.
    const blocked = await waitFor(() => says() === 'guest:blocked', 180_000, 4000);
    expect(blocked, `it says that the way is blocked, not ${says()}`).toBe(true);
    // It stays on the air for 3 minutes, the Gateway may just be starting; then a guest would only get no address.
    expect(await airAt(net.ssid, false, 270_000), 'a guest would get no address: not on the air').toBe(true);
    await expect(entry(page)).toContainText('does not get through to it', { timeout: 60_000 });
    proofBoth('GUEST-10', 'the way is blocked: after 3 minutes the network is off the air at the access point and the page says why');
  } finally {
    sh(GW, `ip link set ${lane} up`);
  }
  expect(await airAt(net.ssid, true, 400_000), 'on the air by itself').toBe(true);
  proofBoth('GUEST-10', 'the way is free again: it comes on the air by itself');

  restart(AP);
  await page.waitForTimeout(15_000);
  expect(await airAt(net.ssid, true, 240_000) && says() === 'guest:ok', 'after a restart of the access point’s network').toBe(true);
  proofBoth('GUEST-15', 'the network service of the access point restarts: the guest network comes back by itself');
  restart(GW);
  await page.waitForTimeout(20_000);
  expect(await waitFor(() => apBssidOf(GW, net.ssid) !== '' && says() === 'guest:ok', 400_000, 5000)).toBe(true);
  expect(await airAt(net.ssid, true, 60_000)).toBe(true);
  proofBoth('GUEST-15', 'the network service of the Gateway restarts: both have the guest network again');
});

test('@mutate @netsap BHL-10 Without a cable: the guest network goes over the wireless link', async ({ page }) => {
  test.setTimeout(1_500_000);
  try {
    await withLink(page, lab!);
    const net = await makeNet(page, 'guest');
    expect(await onAirAt(AP, net)).not.toBe('');
    await pullCable(400);
    expect(await linkedWithoutCable(180_000)).toBe(true);
    // Asks again: is the Gateway heard through the lane, now over the air?
    sh(AP, '/etc/init.d/flux-ap-nets restart; true', 90_000);
    expect(await waitFor(() => says() === 'guest:ok', 120_000, 4000), says()).toBe(true);
    expect(await airAt(net.ssid, true)).toBe(true);
    proofBoth('BHL-10', 'without the cable the guest network at the access point still reaches the Gateway');
    await backOnCable();
    expect(await waitFor(() => says() === 'guest:ok', 120_000, 4000)).toBe(true);
    for (const ip of [GW, AP]) expect(uciChanges(ip)).toBe('');
    proofBoth('BHL-10', 'the cable is back: the guest network goes on');
  } finally {
    await endLink(lab!);
  }
});
