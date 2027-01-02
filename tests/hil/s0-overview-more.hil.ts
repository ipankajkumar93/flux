// Overview while something changes: a cable pulled (OV-03), clients on both bands (OV-05), a client that walks to the
// other router (OV-06), an access point that goes away (OV-07), each router's own values (OV-08), a router without a
// temperature sensor (OV-09), search by access point (OV-11). Nothing is written to a configuration.
import { expect, test, type Page } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { DUT, ON_AP, apBssidOf, expectColumn, uplinkOf } from './lib/dut';
import { proof } from './lib/proof';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  reachable,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { station, type Station } from './lib/station';
import { signIn } from './lib/ui';
import { cablePort } from './lib/wirelessLink';
import { cutCable, plugCable } from './lib/wayBack';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
let before: Record<string, Record<string, string>> = {};
test.beforeAll(() => expectColumn());
test.beforeEach(() => {
  for (const ip of [GW, AP]) expect(uciChanges(ip), 'start clean').toBe('');
  before = { [GW]: configSnapshot(GW), [AP]: configSnapshot(AP) };
});
test.afterEach(async () => {
  expect(await waitFor(() => reachable(AP), 120_000, 3000), 'the access point answers').toBe(true);
  for (const ip of [GW, AP]) expect(changedConfigs(before[ip]!, configSnapshot(ip)), 'nothing written').toEqual([]);
});

const stations = (ip: string, phy: string) =>
  sh(
    ip,
    `for i in $(iw dev | sed -n 's/.*Interface \\(${phy}-ap[0-9]*\\)$/\\1/p'); do iw dev $i station dump | sed -n 's/^Station \\([^ ]*\\).*/\\1/p'; done; true`
  )
    .split('\n')
    .filter(Boolean)
    .map((m) => m.toLowerCase());
/** Name and key of the Wi-Fi that both routers send on 2.4 GHz. The key is never printed. */
function mainNet(ip: string): { ssid: string; key: string } {
  const ssid = sh(ip, "iw dev phy0-ap0 info | sed -n 's/.*ssid //p'");
  const sec = sh(ip, 'uci show wireless')
    .split('\n')
    .map((l) => /^wireless\.([^.=]+)\.ssid='(.*)'$/.exec(l))
    .find((m) => m?.[2] === ssid)?.[1];
  expect(sec, `the settings of the 2.4 GHz network of ${ip}`).toBeTruthy();
  return { ssid, key: uciGet(ip, `wireless.${sec}.key`) };
}
const topo = (page: Page) => main(page).locator('svg.topo');
const hub = (page: Page, name: string) => topo(page).locator(`[role="button"][aria-pressed][aria-label^="${name} — "]`);
const count = async (page: Page, name: string): Promise<number> => {
  const h = hub(page, name);
  return (await h.count()) ? Number(/— (\d+)$/.exec((await h.getAttribute('aria-label')) ?? '')?.[1] ?? NaN) : 0;
};
async function open(page: Page, name: string): Promise<void> {
  const h = hub(page, name);
  if ((await h.getAttribute('aria-pressed')) !== 'true') await h.click();
}
/** The access point as the topology draws it, e.g. "Attic (Adopted AP) — 2 devices"; '' when it is not drawn. */
async function drawnAp(page: Page): Promise<string> {
  if (!(await hub(page, 'Beacons').count())) return '';
  await open(page, 'Beacons');
  const item = topo(page).locator('[role="button"][aria-label*=" AP) — "]').first();
  return (await item.count()) ? ((await item.getAttribute('aria-label')) ?? '') : '';
}
const onAp = async (page: Page) => Number(/— (\d+) devices/.exec(await drawnAp(page))?.[1] ?? NaN);
async function start(page: Page): Promise<void> {
  await signIn(page, GW, 'overview');
  await signInToAp(page);
  await page.goto(page.url().replace(/#.*/, '#overview'));
  await expect(topo(page)).toBeVisible({ timeout: 30_000 });
}

test('@mutate @ovmore OV-03 A cable is pulled and plugged in again: the port and the number follow', async ({
  page
}) => {
  test.setTimeout(300_000);
  // R2 switches its own port off, so R1 loses the carrier as with a pulled plug. R2 brings it back by itself.
  const far = sh(AP, 'for p in /sys/class/net/lan*; do [ "$(cat $p/carrier 2>/dev/null)" = 1 ] && basename $p; done; true').split('\n');
  expect(far.length, 'R2 has exactly one cable').toBe(1);
  const near = cablePort();
  const links = () =>
    Number(sh(GW, 'cat /sys/class/net/lan*/carrier /sys/class/net/wan/carrier 2>/dev/null | grep -c 1'));
  const n = links();
  await signIn(page, GW, 'overview');
  const panel = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: /^Physical Ports/ }) });
  const pill = panel.locator('.cnt-pill');
  await expect(pill).toHaveText(new RegExp(`^${n} / `), { timeout: 30_000 });
  sh(AP, `(sleep 1; ip link set ${far[0]} down; sleep 60; ip link set ${far[0]} up) >/dev/null 2>&1 </dev/null & true`);
  expect(await waitFor(() => trySh(GW, `cat /sys/class/net/${near}/carrier`) === '0', 20_000, 1000)).toBe(true);
  await expect(pill, 'pulled').toHaveText(new RegExp(`^${n - 1} / `), { timeout: 45_000 });
  expect(await waitFor(() => trySh(GW, `cat /sys/class/net/${near}/carrier`) === '1', 90_000, 1000)).toBe(true);
  await expect(pill, 'plugged in').toHaveText(new RegExp(`^${n} / `), { timeout: 45_000 });
  proof('OV-03', 'a cable pulled and plugged in is followed');
});

test('@mutate @ovmore OV-05 OV-11 Clients of both bands under the right router; search by access point', async ({
  page
}) => {
  test.setTimeout(900_000);
  const net = mainNet(GW);
  const [mac24, mac5] = ['02:00:5e:44:66:24', '02:00:5e:44:66:05'];
  const joined: Station[] = [];
  // R2's radio follows R1's 5 GHz channel as a client only while its own network there is off.
  sh(AP, `ubus call network.wireless down '{"device":"radio1"}'; sleep 5; true`, 60_000);
  try {
    await start(page);
    for (const [band, phy, mac] of [
      ['2.4 GHz', 'phy0', mac24],
      ['5 GHz', 'phy1', mac5]
    ] as const) {
      // R2 can be one device at a time.
      await joined.pop()?.leave();
      joined.push(
        await station({ on: AP, phy, ...net, bssid: apBssidOf(GW, net.ssid, phy), leaseFrom: GW, gateway: GW, mac })
      );
      expect(stations(GW, phy), `the kernel of R1 has it on ${band}`).toContain(mac);
      await expect.poll(() => count(page, band), { timeout: 40_000 }).toBe(stations(GW, phy).length);
      await open(page, band);
      const seen: string[] = [];
      const items = topo(page).locator('[role="button"][aria-label]:not([aria-pressed])');
      for (let i = 0; i < (await items.count()); i++) {
        await items.nth(i).click();
        const dlg = page.getByRole('dialog', { name: 'Device details' });
        await expect(dlg).toBeVisible();
        await expect(dlg.locator('.skel, .loading-box')).toHaveCount(0, { timeout: 15_000 });
        seen.push((await dlg.innerText()).toLowerCase());
        await page.keyboard.press('Escape');
        await expect(dlg).toBeHidden();
      }
      expect(seen.filter((t) => t.includes(mac)).length, `drawn once under ${band}`).toBe(1);
      expect(seen.filter((t) => t.includes(mac === mac24 ? mac5 : mac24)).length, 'the other one is not here').toBe(0);
    }
    proof('OV-05', 'clients of both bands under the right router');

    // One on R2 as well: R1's 2.4 GHz radio is the client (both routers send on the same channel).
    const macAp = '02:00:5e:44:66:42';
    const apNet = mainNet(AP);
    joined.push(
      await station({
        on: GW,
        phy: 'phy0',
        ...apNet,
        bssid: apBssidOf(AP, apNet.ssid),
        leaseFrom: GW,
        gateway: GW,
        mac: macAp
      })
    );
    expect(stations(AP, 'phy0')).toContain(macAp);
    const box = main(page).getByRole('searchbox', { name: 'Search connected devices' });
    const rows = main(page).locator('table.clients tbody tr');
    await box.fill(sh(AP, 'uci get system.@system[0].hostname'));
    await expect(rows.filter({ hasText: new RegExp(macAp, 'i') })).toHaveCount(1, { timeout: 40_000 });
    await expect(rows.filter({ hasText: new RegExp(`${mac24}|${mac5}`, 'i') })).toHaveCount(0);
    proof('OV-11', 'finds by the access point a device is on');
  } finally {
    for (const s of joined) await s.leave();
    sh(AP, `ubus call network.wireless up '{"device":"radio1"}'; sleep 15; true`, 60_000);
  }
});

test('@mutate @ovmore OV-06 A client walks from the Gateway to the access point: the drawing follows', async ({
  page
}) => {
  test.setTimeout(900_000);
  const mac = '02:00:5e:44:66:77';
  await start(page);
  await expect
    .poll(() => onAp(page), { timeout: 40_000 })
    .toBe(stations(AP, 'phy0').length + stations(AP, 'phy1').length);
  const net = mainNet(GW);
  const first = await station({ on: AP, ...net, bssid: apBssidOf(GW, net.ssid), leaseFrom: GW, gateway: GW, mac });
  let second: Station | undefined;
  try {
    const here = stations(GW, 'phy0').length;
    await expect.poll(() => count(page, '2.4 GHz'), { timeout: 40_000 }).toBe(here);
    const there = await onAp(page);
    await first.leave();
    const apNet = mainNet(AP);
    second = await station({ on: GW, ...apNet, bssid: apBssidOf(AP, apNet.ssid), leaseFrom: GW, gateway: GW, mac });
    expect(stations(GW, 'phy0'), 'left R1').not.toContain(mac);
    expect(stations(AP, 'phy0'), 'joined R2').toContain(mac);
    // Two polls of the topology (5 s each) and the time to draw them.
    const both: string[] = [];
    const t0 = Date.now();
    let moved = 0;
    while (Date.now() - t0 < 30_000) {
      const [g, a] = [await count(page, '2.4 GHz'), await onAp(page)];
      // Another device may join R1 meanwhile: only more than its kernel has is wrong. Asked twice, the page polls every 5 s.
      if (g >= here && a > there) {
        const real = stations(GW, 'phy0');
        if (real.includes(mac) || g > real.length) both.push(`${Date.now() - t0} ms: R1 ${g} (kernel ${real.length}), R2 ${a}`);
      }
      if (g === here - 1 && a === there + 1 && !moved) moved = Date.now() - t0;
      await page.waitForTimeout(400);
    }
    console.log(`OV-06 drawn at its new place after ${moved} ms`);
    expect(moved, 'drawn at R2').toBeGreaterThan(0);
    expect(moved, 'within two polls').toBeLessThan(12_000);
    proof('OV-06', 'the drawing follows within two polls');
    // One poll of 5 s may still show a device that just left R1.
    expect(both.filter((l) => parseInt(l) > 6_000), 'never on both routers').toEqual([]);
    proof('OV-06', 'never on both routers');
  } finally {
    await first.leave();
    await second?.leave();
  }
});

test('@mutate @ovmore OV-07 The access point goes away and comes back: marked offline, back without a reload', async ({
  page
}) => {
  test.setTimeout(600_000);
  await start(page);
  await expect.poll(() => drawnAp(page), { timeout: 40_000 }).toContain('Adopted AP');
  const normal = (await drawnAp(page)).replace(/ — .*/, '');
  await page.evaluate(() => Object.assign(window, { hilSamePage: true }));
  const port = cablePort();
  try {
    cutCable(GW, port, 180);
    expect(await waitFor(() => !reachable(AP), 30_000, 1000), 'the access point is away').toBe(true);
    await expect
      .poll(async () => `${await drawnAp(page)} ${await topo(page).innerHTML()}`, {
        timeout: 90_000,
        message: 'the drawing says that it is offline'
      })
      .toMatch(/offline|not reachable|unreachable/i);
    proof('OV-07', 'marked offline');
    plugCable(GW, port);
    expect(await waitFor(() => reachable(AP), 90_000, 2000)).toBe(true);
    await expect
      .poll(async () => `${await drawnAp(page)} ${await topo(page).innerHTML()}`, { timeout: 90_000 })
      .not.toMatch(/offline|not reachable|unreachable/i);
    expect(await drawnAp(page)).toContain(normal);
    expect(await page.evaluate(() => 'hilSamePage' in window), 'the page was not loaded again').toBe(true);
    proof('OV-07', 'back without a reload');
  } finally {
    plugCable(GW, port);
  }
});

test('@ovmore OV-08 Board, uptime, temperature and clock of each router', async ({ page }) => {
  test.setTimeout(240_000);
  for (const ip of [GW, AP]) {
    await signIn(page, ip, 'overview');
    const card = main(page)
      .locator('button.hcard')
      .filter({ has: page.locator('.hcard-title', { hasText: /^System$/ }) });
    const clock = card.locator('.hclock-v b');
    await expect(clock).toHaveText(/\d/, { timeout: 30_000 });
    const text = (await card.innerText()).replace(/\s+/g, ' ');
    const now = sh(
      ip,
      `echo "$(cut -d. -f1 /proc/uptime) $(date +%H:%M) $(cat /sys/class/thermal/thermal_zone*/temp /sys/class/hwmon/hwmon*/temp*_input 2>/dev/null | sort -n | tail -1) $(. /etc/openwrt_release; echo $DISTRIB_RELEASE)"`
    ).split(' ');
    const [up, hm, hot, release] = [Number(now[0]), now[1]!, Number(now[2]) / 1000, now[3]!];
    const pad = (n: number) => String(n).padStart(2, '0');
    const minutes = Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
    const shown = /(\d+):(\d+)(?:\s*([AP])M)?/i.exec(await clock.innerText())!;
    const half = shown[3]?.toUpperCase();
    const h = (Number(shown[1]) % (half ? 12 : 24)) + (half === 'P' ? 12 : 0);
    const off = Math.abs(h * 60 + Number(shown[2]) - minutes);
    expect(Math.min(off, 1440 - off), `clock of ${ip}: ${pad(h)}:${shown[2]}, router ${hm}`).toBeLessThanOrEqual(1);
    const c = Number(/(\d+)\s*°C/.exec(text)?.[1]);
    expect(Math.abs(c - hot), `temperature of ${ip}: page ${c}, hottest sensor ${hot}`).toBeLessThanOrEqual(5);
    const uptime = text.replace(/.*Uptime\s*/, '');
    const days = Math.floor(up / 86_400);
    const hours = Math.floor(up / 3600) % 24;
    expect(uptime, `uptime of ${ip}: ${up} s`).toMatch(new RegExp(days ? `${days} ?d` : hours ? `${hours} ?h` : 'm'));
    await topo(page).locator('g.node').nth(1).click();
    await expect(main(page).locator('.panel.detail')).toContainText(sh(ip, 'cat /tmp/sysinfo/model'));
    await expect(main(page).locator('.panel.detail'), 'the release that runs').toContainText(release);
  }
  proof('OV-08', 'board, uptime, temperature and clock of each router');
});

test('@mutate @ovmore OV-09 A router without a sensor shows no temperature, not 0 and not an empty field', async ({
  page
}) => {
  test.setTimeout(240_000);
  // An empty folder over the two places where the kernel lists sensors; the router takes it away by itself.
  const undo = 'umount /sys/class/thermal; umount /sys/class/hwmon; rmdir /tmp/hil-empty';
  sh(
    DUT,
    `mkdir -p /tmp/hil-empty && mount -o bind /tmp/hil-empty /sys/class/thermal && mount -o bind /tmp/hil-empty /sys/class/hwmon; (sleep 180; ${undo}) >/dev/null 2>&1 </dev/null & true`
  );
  try {
    expect(sh(DUT, 'ubus call flux.monitor thermal'), 'the router reports none').toMatch(/"sensors": \[\s*\]/);
    await signIn(page, DUT, 'overview');
    const card = main(page)
      .locator('button.hcard')
      .filter({ has: page.locator('.hcard-title', { hasText: /^System$/ }) });
    await expect(card.locator('.hclock-v b')).toHaveText(/\d/, { timeout: 30_000 });
    await expect(card).toContainText('Uptime');
    await expect(card).not.toContainText(/°C|Temperature/);
    proof('OV-09', 'no temperature shown without a sensor');
  } finally {
    trySh(DUT, `${undo}; true`);
  }
  expect(sh(DUT, 'ls /sys/class/thermal | grep -c thermal_zone'), 'the sensors are back').not.toBe('0');
});

test('@ovmore OV-09 Behind another router: the page names it and what it means', async ({ page }) => {
  const up = uplinkOf(DUT);
  expect(up.address, 'the uplink of the lab has a private address').toMatch(/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./);
  await signIn(page, DUT, 'overview');
  await topo(page).locator('g.node').filter({ hasText: 'Internet' }).click();
  const detail = main(page).locator('.panel.detail');
  await expect(detail).toContainText(up.address, { timeout: 30_000 });
  await expect(detail, 'named as another router, not only as the provider').toContainText(/double NAT|another router/i);
  await expect(detail, 'and what does not work').toContainText(
    /Port forwarding and DMZ cannot be reached from outside/
  );
  proof('OV-09', 'double NAT is named');
});
