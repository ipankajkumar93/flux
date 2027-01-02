// Live Monitor on the Gateway against the kernel's counters: MON-01 a steady stream on a LAN port and the uplink |
// MON-02 flow offloading, more than 4 GB, an interface that goes and comes back. R2 downloads over its cable.
import { createSocket } from 'node:dgram';
import { expect, test, type Page } from '@playwright/test';
import { ON_AP, expectColumn, uplinkOf } from './lib/dut';
import { proof } from './lib/proof';
import { neighbour } from './lib/guests';
import { AP, GW, changedConfigs, configSnapshot, restoreConfigs, sh, trySh, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const box = (page: Page, n: number) => main(page).locator('.traffic-big .tbox').nth(n).locator('.v');
const row = (page: Page, dev: string) =>
  main(page)
    .locator('.tbl-desktop tbody tr')
    .filter({ has: page.locator('button.ifname', { hasText: new RegExp(`^${dev}$`) }) });
/** "12.3 Mbps" in bits per second. */
function bits(text: string): number {
  const m = /([\d.]+)\s*(Gbps|Mbps|Kbps)/.exec(text.replace(/\u00a0/g, ' '));
  if (!m) throw new Error(`no rate in "${text}"`);
  return Number(m[1]) * (m[2] === 'Gbps' ? 1e9 : m[2] === 'Mbps' ? 1e6 : 1e3);
}
const counters = (dev: string) =>
  sh(GW, `cd /sys/class/net/${dev}/statistics; cat rx_bytes tx_bytes; cut -d' ' -f1 /proc/uptime`)
    .split('\n')
    .map(Number) as [number, number, number];
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

let before: Record<string, string> = {};
let uplink = '';
test.beforeAll(() => {
  expectColumn();
  before = configSnapshot(GW);
  uplink = sh(GW, `ubus call network.interface.${uplinkOf(GW).iface} status | jsonfilter -e '@.l3_device'`).trim();
});
test.afterEach(() => {
  trySh(AP, 'kill $(cat /tmp/hil-mon.pid) 2>/dev/null; rm -f /tmp/hil-mon.pid; true');
  trySh(GW, 'killall -q ping; true');
  restoreConfigs(GW, before);
});
/** R2 pulls data from the internet at 2.5 MB/s for `sec` seconds. */
function stream(sec: number) {
  sh(
    AP,
    `(curl -s -o /dev/null --limit-rate 2500k 'https://speed.cloudflare.com/__down?bytes=${Math.min(sec * 2_560_000, 95_000_000)}' >/dev/null 2>&1 & echo $! > /tmp/hil-mon.pid)`
  );
}
/** The port of R1 that R2's cable is in: the one that sends while R2 downloads. */
function portOfR2(): string {
  const all = sh(GW, 'ls /sys/class/net/br-lan/brif')
    .split('\n')
    .filter((d) => /^(lan|eth)/.test(d));
  const now = () => all.map((d) => counters(d)[1]);
  const a = now();
  sh(GW, 'sleep 3');
  const grown = now().map((v, i) => v - a[i]!);
  return all[grown.indexOf(Math.max(...grown))]!;
}
async function select(page: Page, dev: string) {
  await row(page, dev).locator('button.ifname').click();
  await expect(box(page, 3)).toHaveText(dev);
}
/** Mean of what the page shows over `sec` seconds, and of the kernel in the same time. */
async function compare(page: Page, dev: string, sec = 20) {
  await select(page, dev);
  await page.waitForTimeout(3000);
  const a = counters(dev);
  const down: number[] = [];
  const up: number[] = [];
  const end = Date.now() + sec * 1000;
  while (Date.now() < end) {
    down.push(bits(await box(page, 0).innerText()));
    up.push(bits(await box(page, 1).innerText()));
    await page.waitForTimeout(1000);
  }
  const b = counters(dev);
  const per = (i: 0 | 1) => ((b[i] - a[i]) * 8) / (b[2] - a[2]);
  const r = { down: mean(down), up: mean(up), kernelDown: per(0), kernelUp: per(1) };
  console.log(
    `MON ${dev}: ${Object.entries(r)
      .map(([k, v]) => `${k} ${(v / 1e6).toFixed(2)}`)
      .join(', ')} Mbps`
  );
  return r;
}

test('@mutate @monmore MON-01 A steady stream: page = kernel, both directions, one interface everywhere', async ({ page }) => {
  test.setTimeout(400_000);
  await signIn(page, GW);
  await openRoute(page, 'live-monitor');
  stream(37);
  const port = portOfR2();
  await expect(row(page, uplink)).toBeVisible({ timeout: 30_000 });
  const net = await compare(page, uplink);
  expect(net.kernelDown, 'a stream of about 20 Mbit/s').toBeGreaterThan(12e6);
  stream(37);
  await page.waitForTimeout(3000);
  const lan = await compare(page, port);
  expect(lan.kernelUp).toBeGreaterThan(12e6);
  expect(Math.abs(net.down / net.kernelDown - 1), 'uplink, received').toBeLessThan(0.05);
  expect(Math.abs(lan.up / lan.kernelUp - 1), `${port}, sent`).toBeLessThan(0.05);
  proof('MON-01', "a steady stream of a known rate: the page is within 5 % of the router's byte counters");
  expect(net.up, 'the uplink hardly sends').toBeLessThan(net.down / 5);
  expect(lan.down, 'the port hardly receives').toBeLessThan(lan.up / 5);
  proof('MON-01', 'download and upload are not swapped, on a LAN port and on the uplink');
  expect(await box(page, 1).innerText(), 'and the unit is written next to it').toContain('Mbps');
  proof('MON-01', 'the unit is Mbps, not MB/s'); // eight times the bytes of the kernel, see above

  // One reading of all places at the same moment.
  const once = await main(page).evaluate((m) => ({
    strip: m.querySelector('[role="tablist"][aria-label="Select interface"] .active')?.textContent?.trim() ?? '',
    boxes: [...m.querySelectorAll('.traffic-big .tbox .v')].map((e) => e.textContent!.replace(/\s+/g, '')),
    table: [...(m.querySelector('.tbl-desktop tr.sel')?.querySelectorAll('td') ?? [])].map((e) =>
      e.textContent!.replace(/\s+/g, '')
    )
  }));
  expect([once.strip, once.boxes[3], once.table[0]], 'the same interface').toEqual([port, port, port]);
  expect(once.table.slice(1, 3), 'the same rates').toEqual(once.boxes.slice(0, 2));
  proof('MON-01', 'the strip, the four boxes and the table show the same interface with the same rate');
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
  proof('MON-01', 'nothing is written');
});

test('@mutate @monmore MON-02 Flow offloading is on: the rate still follows the traffic', async ({ page }) => {
  test.setTimeout(300_000);
  sh(
    GW,
    "uci set firewall.@defaults[0].flow_offloading='1'; uci commit firewall; /etc/init.d/firewall reload >/dev/null 2>&1"
  );
  expect(sh(GW, 'nft list ruleset | grep -c flowtable'), 'offloading is live').not.toBe('0');
  await signIn(page, GW);
  await openRoute(page, 'live-monitor');
  await select(page, uplink);
  sh(
    AP,
    `rm -f /tmp/hil-mon.out; (curl -s -o /dev/null --limit-rate 2500k -w '%{speed_download}' 'https://speed.cloudflare.com/__down?bytes=80000000' > /tmp/hil-mon.out 2>/dev/null & echo $! > /tmp/hil-mon.pid)`
  );
  await page.waitForTimeout(5000);
  const seen: number[] = [];
  for (let i = 0; i < 20; i++) {
    seen.push(bits(await box(page, 0).innerText()));
    await page.waitForTimeout(1000);
  }
  expect(await waitFor(() => trySh(AP, '[ -s /tmp/hil-mon.out ] && echo y') === 'y', 60_000)).toBe(true);
  const got = Number(sh(AP, 'cat /tmp/hil-mon.out; rm -f /tmp/hil-mon.out')) * 8;
  console.log(`MON-02 page ${(mean(seen) / 1e6).toFixed(2)}, R2 received ${(got / 1e6).toFixed(2)} Mbps`);
  expect(got).toBeGreaterThan(8e6);
  expect(mean(seen) / got).toBeGreaterThan(0.9);
  expect(mean(seen) / got, 'with the headers of the packets').toBeLessThan(1.2);
  proof('MON-02', 'flow offloading on: the rate still follows the real traffic');
});

test('@mutate @monmore MON-02 More than 4 GB on one interface', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await openRoute(page, 'live-monitor');
  // This computer sends to a closed port of the router: its LAN port counts every packet.
  const ports = sh(GW, 'ls /sys/class/net/br-lan/brif')
    .split('\n')
    .filter((d) => /^(lan|eth)/.test(d));
  const a = ports.map((d) => counters(d)[0]);
  const socket = createSocket('udp4');
  const packet = Buffer.alloc(1400);
  let run = true;
  const push = () => {
    if (run) socket.send(packet, 18599, GW, () => setImmediate(push));
  };
  try {
    for (let i = 0; i < 64; i++) push();
    await page.waitForTimeout(4000);
    const grown = ports.map((d, i) => counters(d)[0] - a[i]!);
    const port = ports[grown.indexOf(Math.max(...grown))]!;
    await select(page, port);
    const total = async () => {
      const m = /([\d.]+) (TB|GB|MB)/.exec(await row(page, port).locator('td').nth(3).innerText())!;
      return Number(m[1]) * (m[2] === 'TB' ? 1e12 : m[2] === 'GB' ? 1e9 : 1e6);
    };
    let last = 0;
    const end = Date.now() + 600_000;
    while (counters(port)[0] < 2 ** 32 + 2e8 && Date.now() < end) {
      const t = await total();
      expect(t, 'the total only grows').toBeGreaterThanOrEqual(last);
      last = t;
      for (const i of [0, 1, 2]) {
        const text = await box(page, i).innerText();
        expect(text).not.toMatch(/-|NaN/);
        expect(bits(text), 'no faster than the port').toBeLessThan(1.1e9);
      }
      await page.waitForTimeout(1000);
    }
    run = false;
    await page.waitForTimeout(3000);
    const [rx, tx] = counters(port);
    expect(rx, 'past 32 bits').toBeGreaterThan(2 ** 32);
    expect(Math.abs((await total()) / (rx + tx) - 1)).toBeLessThan(0.01);
    proof('MON-02', 'more than 4 GB counted: the total goes on, no jump and no negative rate');
  } finally {
    run = false;
    socket.close();
  }
});

test('@mutate @monmore MON-02 An interface goes away and comes back with counters from zero', async ({ page }) => {
  test.setTimeout(200_000);
  // The page lists what the network service knows: the interface goes through the settings.
  const make = () => {
    sh(
      GW,
      `uci set network.hilgone_dev=device; uci set network.hilgone_dev.type=8021q; uci set network.hilgone_dev.ifname=br-lan; uci set network.hilgone_dev.vid=905; uci set network.hilgone_dev.name=hilgone
uci set network.hilgone=interface; uci set network.hilgone.proto=static; uci set network.hilgone.device=hilgone; uci set network.hilgone.ipaddr=192.168.249.1/30; uci commit network; ubus call network reload
i=0; until ip -4 addr show dev hilgone 2>/dev/null | grep -q 192.168.249.1 || [ $i = 20 ]; do i=$((i+1)); sleep 1; done`,
      60_000
    );
    neighbour(GW, 'NEWNEIGH', { dev: 'hilgone', dst: '192.168.249.2', lladdr: '02:48:0e:00:00:02' });
    sh(GW, 'for i in $(seq 1 40); do (ping -q -s 1400 -c 60 192.168.249.2 >/dev/null 2>&1 &); done');
  };
  const remove = () =>
    sh(
      GW,
      'killall -q ping; uci delete network.hilgone; uci delete network.hilgone_dev; uci commit network; ubus call network reload; sleep 3',
      60_000
    );
  make();
  await signIn(page, GW);
  await openRoute(page, 'live-monitor');
  await expect(row(page, 'hilgone')).toBeVisible({ timeout: 30_000 });
  await select(page, 'hilgone');
  await expect.poll(async () => bits(await box(page, 1).innerText()), { timeout: 20_000 }).toBeGreaterThan(1e5);
  remove();
  await expect(row(page, 'hilgone')).toHaveCount(0, { timeout: 15_000 });
  await expect(box(page, 3), 'the page shows the internet line instead').toHaveText(uplink);
  await expect(main(page)).not.toContainText('Could not read traffic counters');
  const at = await main(page).locator('.tbl-desktop tbody').innerText();
  await expect.poll(() => main(page).locator('.tbl-desktop tbody').innerText(), { timeout: 15_000 }).not.toBe(at);
  proof('MON-02', 'an interface that goes away leaves the list, the page goes on');
  make();
  await expect(row(page, 'hilgone')).toBeVisible({ timeout: 15_000 });
  await select(page, 'hilgone');
  for (let i = 0; i < 12; i++) {
    for (const n of [0, 1, 2]) {
      const text = await box(page, n).innerText();
      expect(text).not.toMatch(/-|NaN/);
      expect(bits(text), 'what 40 pings a second can be, not more').toBeLessThan(5e6);
    }
    await page.waitForTimeout(1000);
  }
  proof('MON-02', 'it comes back with counters from zero: no negative rate and no huge peak');
  remove();
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
});
