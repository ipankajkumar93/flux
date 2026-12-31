// Traffic & SQM > Live Monitor on the Gateway (R1), read-only. Real traffic is made on R1 and Flux's
// per-interface rate is compared with the kernel's own byte counters over the same seconds:
//  - lo: R1 downloads its own Flux bundle over https://127.0.0.1 in a loop → "Received" on lo.
//  - phy1-ap0 (5 GHz AP): R2 joins FluxHIL-5 as a client (held; R2's own 5 GHz AP is moved at runtime
//    to R1's channel for that, and back); R1 pings it with 1400-byte packets
//    from 30 parallel pings → "Sent" on phy1-ap0.
// The selected interface is the one shown; the rate is within ×3 of the kernel's average. Nothing written.
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, waitFor, configSnapshot, changedConfigs } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { probeWifiHeld, cleanupProbe } from './lib/wifiClient';
import { proof } from './lib/proof';

const MAC = '02:48:11:00:00:07';
const main = (page: Page) => page.locator('.main');
const ctr = (dev: string, dir: 'rx' | 'tx') => Number(sh(GW, `cat /sys/class/net/${dev}/statistics/${dir}_bytes`));
const box = (page: Page, n: number) => main(page).locator('.traffic-big .tbox').nth(n).locator('.v');
const mbps = (t: string) => {
  const m = t.replace(/\u00a0/g, ' ').match(/([\d.]+)\s*(Gbps|Mbps|Kbps)/);
  return m ? Number(m[1]) * (m[2] === 'Gbps' ? 1000 : m[2] === 'Kbps' ? 0.001 : 1) : NaN;
};
let before: Record<string, string> = {};
let r2Freq0 = '';
let r2Center0 = '';
const r2Back = () => {
  if (r2Freq0) trySh(AP, `ubus call hostapd.phy1-ap0 switch_chan '{"freq":${r2Freq0},"center_freq1":${r2Center0},"bandwidth":80,"vht":true,"bcn_count":5}'`);
};
test.beforeAll(() => {
  before = configSnapshot(GW);
});
test.afterAll(() => {
  trySh(GW, 'killall -q uclient-fetch; killall -q ping; true');
  cleanupProbe(AP);
  r2Back();
});

async function measure(page: Page, dev: string, dir: 'rx' | 'tx', boxIdx: number) {
  // The strip lists the 6 busiest interfaces (tabStrip gives them role tab): wait for the traffic to put it there.
  const btn = main(page).getByRole('tablist', { name: 'Select interface' }).locator('button').filter({ hasText: new RegExp(`^${dev}$`) });
  // Not among the 6 busiest (ranked by bytes so far)? Every interface is also in the table below.
  // (a table on a wide screen, cards on a phone).
  const inTable = main(page)
    .locator('button.ifname, button.mcard')
    .filter({ has: page.locator(`:text-is("${dev}")`) })
    .or(main(page).locator('button.ifname').filter({ hasText: new RegExp(`^${dev}$`) }))
    .filter({ visible: true });
  await expect(btn.or(inTable).first()).toBeVisible({ timeout: 30_000 });
  if (await btn.count()) await btn.click();
  else await inTable.click();
  await expect(box(page, 3), 'Interface box').toHaveText(dev);
  await page.waitForTimeout(4000);
  const k0 = ctr(dev, dir);
  const t0 = Date.now();
  const seen: number[] = [];
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(1000);
    seen.push(mbps(await box(page, boxIdx).innerText()));
  }
  const kernel = ((ctr(dev, dir) - k0) * 8) / ((Date.now() - t0) / 1000) / 1e6;
  const flux = seen.sort((a, b) => a - b)[5]!;
  console.log(`TM1 ${dev} ${dir}: Flux median ${flux.toFixed(3)} Mbps (samples ${seen.map((x) => x.toFixed(2)).join(',')}), kernel ${kernel.toFixed(3)} Mbps`);
  expect(kernel, `real ${dir} traffic on ${dev}`).toBeGreaterThan(0.05);
  expect(flux / kernel, `Flux rate on ${dev} matches the kernel counters`).toBeGreaterThan(1 / 3);
  expect(flux / kernel).toBeLessThan(3);
}

test('@tm1 TM1 Live Monitor: lo and phy1-ap0 rates = kernel byte counters under real traffic', async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page, GW);
  await openRoute(page, 'live-monitor');
  await expect(main(page).getByRole('tablist', { name: 'Select interface' })).toBeVisible({ timeout: 30_000 });

  const asset = sh(GW, 'ls /www/flux/assets | grep "^Shell-.*\\.js$" | head -1').trim();
  sh(GW, `(e=$(( $(date +%s)+45 )); while [ $(date +%s) -lt $e ]; do uclient-fetch -q --no-check-certificate -O /dev/null https://127.0.0.1/flux/assets/${asset}; done) >/dev/null 2>&1 </dev/null &`);
  await measure(page, 'lo', 'rx', 0);
  proof('TM1', "lo: the rate is the kernel's while the router downloads");
  trySh(GW, 'killall -q uclient-fetch; true');

  // R2's own 5 GHz AP shares its radio with the probe: move it at runtime (CSA, no uci) to R1's primary
  // channel in the same 80 MHz block so the probe can join R1; it is moved back at the end.
  const r2Chan = () => (trySh(AP, "iw dev phy1-ap0 info | sed -n 's/.*channel \\([0-9]*\\) (\\([0-9]*\\) MHz).*/\\2/p'") ?? '').trim();
  // R1's 5 GHz AP is hidden from `iw dev` (it shares the radio with the uplink STA): hostapd + the STA.
  const r1Freq = String((JSON.parse(sh(GW, 'ubus call hostapd.phy1-ap0 get_status')) as { freq: number }).freq);
  const r1Center = (trySh(GW, "iw dev phy1-sta0 info | sed -n 's/.*center1: \\([0-9]*\\) MHz.*/\\1/p'") ?? '').trim();
  r2Freq0 = r2Chan();
  r2Center0 = (trySh(AP, "iw dev phy1-ap0 info | sed -n 's/.*center1: \\([0-9]*\\) MHz.*/\\1/p'") ?? '').trim();
  console.log(`TM1 R1 5 GHz ${r1Freq}/${r1Center}; R2 5 GHz ${r2Freq0}/${r2Center0}`);
  if (r2Freq0 !== r1Freq) {
    sh(AP, `ubus call hostapd.phy1-ap0 switch_chan '{"freq":${r1Freq},"center_freq1":${r1Center},"bandwidth":80,"vht":true,"bcn_count":5}'`);
    expect(await waitFor(() => r2Chan() === r1Freq, 30_000), 'R2 5 GHz AP on R1 channel (runtime)').toBe(true);
  }
  const held = probeWifiHeld(AP, 'phy1', uciGet(GW, 'wireless.default_radio1.ssid'), uciGet(GW, 'wireless.default_radio1.key'), 120, MAC);
  expect(await waitFor(() => (trySh(GW, 'iw dev phy1-ap0 station dump') ?? '').includes(MAC), 90_000, 3000), 'R2 is a client of R1 5 GHz').toBe(true);
  let ip = '';
  expect(await waitFor(() => !!(ip = (trySh(GW, `awk 'tolower($2)=="${MAC}"{print $3}' /tmp/dhcp.leases`) ?? '').trim()), 60_000, 2000), 'client lease').toBe(true);
  sh(GW, `for i in $(seq 1 30); do ping -q -s 1400 -c 45 ${ip} >/dev/null 2>&1 & done; true`);
  await measure(page, 'phy1-ap0', 'tx', 1);
  proof('TM1', "5 GHz: the rate is the kernel's while a client gets data");
  trySh(GW, 'killall -q ping; true');
  cleanupProbe(AP);
  await held.catch(() => undefined);
  r2Back();
  expect(await waitFor(() => (trySh(AP, "iw dev phy1-ap0 info | sed -n 's/.*channel [0-9]* (\\([0-9]*\\) MHz).*/\\1/p'") ?? '').trim() === r2Freq0, 30_000), 'R2 5 GHz AP back on its channel').toBe(true);
  r2Freq0 = '';

  expect(changedConfigs(before, configSnapshot(GW)), 'nothing written').toEqual([]);
  proof('TM1', "nothing is written");
});
