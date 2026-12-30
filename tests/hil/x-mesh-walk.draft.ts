// A real client between both routers (this computer's own Wi-Fi): walk test (MESH-01), strict steering for 30 minutes
// (MESH-03), a restart of the Gateway meanwhile (MESH-06) and the roam of a mixed mesh (MESH-07).
// Risky: this computer leaves the owner's Wi-Fi for that time (its internet then comes through the Gateway), and R1
// restarts once. A timer brings the owner's Wi-Fi back when the test dies.
import { test, expect, type Page } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { ON_AP } from './lib/dut';
import { main, needMode, putLab, takeLab, type Lab } from './lib/manage';
import {
  address,
  bssid,
  download,
  goHome,
  heard,
  leaveHome,
  macOf,
  moveTo,
  ownMac,
  watchGap,
  type Band
} from './lib/laptopWifi';
import { countSince, markLog } from './lib/logMark';
import { proofBoth } from './lib/proof';
import { AP, GW, reachable, sh, trySh, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let lab: Lab;
test.beforeEach(() => {
  needMode('adopt');
  lab = takeLab();
});
test.afterEach(async () => {
  await goHome();
  putLab(lab);
});
const pause = (s: number) => new Promise((r) => setTimeout(r, s * 1000));

/** Joined at this router, by a normal move if it chose the other one. */
async function startAt(ip: string, band: Band): Promise<void> {
  if (bssid() !== macOf(ip, band)) await moveTo(ip, band);
  await pause(15);
  expect(bssid(), `at ${ip}`).toBe(macOf(ip, band));
}

for (const band of ['2.4 GHz', '5 GHz'] as const) {
  test(`@mutate @risky @walk MESH-01 MESH-07 from the Gateway to the access point and back on ${band}`, async () => {
    test.setTimeout(900_000);
    await leaveHome(band, 14);
    await startAt(GW, band);
    const ip = address();
    const call = download(18_000_000, 300_000); // a minute on one connection
    const gaps: number[] = [];
    for (const to of [AP, GW]) {
      const watch = watchGap('1.1.1.1');
      await pause(4);
      const m = await moveTo(to, band);
      await pause(6);
      const g = watch.stop();
      gaps.push(g.longest);
      console.log(
        `MESH-01 ${band} to ${to}: ${m.seconds.toFixed(1)} s, fast ${m.fast}, longest gap ${g.longest.toFixed(2)} s`
      );
      expect(g.answers, 'online around the move').toBeGreaterThan(20);
      expect(m.fast, `fast roaming to ${to}`).toBe(true);
    }
    if (band === '2.4 GHz') proofBoth('MESH-01', '2.4 GHz: a client moves to the other router with fast roaming');
    else proofBoth('MESH-01', '5 GHz: a client moves to the other router with fast roaming');
    const done = await call;
    expect(done.ok, `one connection from start to end (${done.got} bytes)`).toBe(true);
    expect(address(), 'the same address').toBe(ip);
    proofBoth('MESH-01', 'it keeps its address and its connections');
    proofBoth('MESH-07', 'a client roams between the Gateway and the Adopted AP');
    for (const g of gaps) expect(g, 'seconds without an answer').toBeLessThan(1);
    proofBoth('MESH-01', 'the gap is below 1 s');
  });
}

async function setKnob(page: Page, knob: string, opt: string, v: number): Promise<void> {
  const box = main(page).locator(`.mx-knob[data-knob="${knob}"]`);
  const preset = box.locator(`button[data-val="${v}"]`);
  await expect(box.locator('button.mx-knob-custom')).toBeEnabled({ timeout: 60_000 });
  if (await preset.count()) await preset.click();
  else {
    await box.locator('button.mx-knob-custom').click();
    await box.locator('input.mx-knob-num').fill(String(v));
    await box.locator('button.mx-knob-set').click();
  }
  for (const ip of [GW, AP]) {
    const runs = () => trySh(ip, `ubus call usteer get_config | jsonfilter -e @.${opt}`) === String(v);
    expect(await waitFor(runs, 120_000, 3000), `${ip} runs ${opt} ${v}`).toBe(true);
  }
}

test('@mutate @risky @walk MESH-03 the strictest steering: no back and forth in 30 minutes', async ({ page }) => {
  test.setTimeout(3_000_000);
  await signIn(page, GW);
  await signInToAp(page);
  await openRoute(page, 'mesh-wi-fi');
  await setKnob(page, 'diff', 'signal_diff_threshold', 12);
  await setKnob(page, 'band', 'band_steering_min_snr', -60);
  await setKnob(page, 'assist', 'min_snr', -60);
  await setKnob(page, 'aggr', 'aggressiveness', 3);
  proofBoth('MESH-03', 'the strictest values run on both routers');
  await page.goto('about:blank');

  await leaveHome('2.4 GHz', 40);
  await pause(20);
  const names = [GW, AP].flatMap((ip) => (['2.4 GHz', '5 GHz'] as const).map((b) => macOf(ip, b)));
  const way = [bssid()];
  const watch = watchGap('1.1.1.1');
  const t0 = Date.now();
  while (Date.now() - t0 < 1_800_000) {
    await pause(2);
    const now = bssid();
    if (now && now !== way.at(-1)) way.push(now);
  }
  const g = watch.stop();
  const told = way.map((b) => ['R1 2.4', 'R1 5', 'R2 2.4', 'R2 5'][names.indexOf(b)] ?? '?');
  console.log(`MESH-03 way: ${told.join(' > ')}; longest gap ${g.longest.toFixed(1)} s, ${g.answers} answers`);
  const returns = way.filter((b, i) => way.indexOf(b) < i).length;
  expect(returns, 'returns to a router it had left').toBeLessThanOrEqual(1);
  proofBoth('MESH-03', 'a client between two routers does not go back and forth for 30 minutes');
  expect(g.longest, 'longest time without an answer').toBeLessThanOrEqual(5);
  proofBoth('MESH-03', 'it stays online the whole time');
});

test('@mutate @risky @walk MESH-06 the Gateway restarts while a client is at the access point', async () => {
  test.setTimeout(1_500_000);
  const boot = (ip: string) => trySh(ip, 'cat /proc/sys/kernel/random/boot_id', 8000) ?? '';
  const id = boot(GW);
  await leaveHome('2.4 GHz', 22);
  await startAt(AP, '2.4 GHz');
  const me = ownMac();
  const air = [macOf(AP, '2.4 GHz'), macOf(AP, '5 GHz')];
  const mark = markLog(AP);
  sh(GW, '(sleep 2; reboot) >/dev/null 2>&1 &');
  await pause(15);
  let down = 0;
  const seen = new Set<string>();
  const at = new Set<string>();
  const back = () => reachable(GW) && boot(GW) !== id;
  for (const end = Date.now() + 420_000; Date.now() < end && !back();) {
    down++;
    at.add(bssid());
    for (const b of heard()) seen.add(b);
    await pause(3);
  }
  expect(back(), 'the Gateway started again').toBe(true);
  expect(down, 'it was away for a while').toBeGreaterThan(1);
  for (const b of air) expect([...seen], 'on the air meanwhile').toContain(b);
  expect(countSince(AP, mark, 'AP-DISABLED'), 'never off').toBe(0);
  proofBoth('MESH-06', 'the Gateway restarts: the access point keeps its networks on the air');
  expect([...at], 'the client stayed there').toEqual([air[0]]);
  expect(countSince(AP, mark, 'AP-STA-DISCONNECTED', me), 'never left').toBe(0);
  proofBoth('MESH-06', 'a client of the access point stays joined');

  const hears = (ip: string, other: string) =>
    (trySh(ip, 'ubus call usteer remote_hosts') ?? '').includes(`"${other}"`) &&
    (trySh(ip, 'ubus call usteer remote_info') ?? '').includes(uciGet(other, 'wireless.default_radio0.ssid'));
  expect(await waitFor(() => hears(GW, AP) && hears(AP, GW), 240_000, 5000), 'both hear each other').toBe(true);
  proofBoth('MESH-06', 'roaming services find each other again');
  await startAt(AP, '2.4 GHz');
  for (const to of [GW, AP]) {
    const m = await moveTo(to, '2.4 GHz');
    expect(m.fast, `fast roaming to ${to}`).toBe(true);
    await pause(12);
  }
  proofBoth('MESH-06', 'after the restart fast roaming works in both directions');
  const online = () => trySh(GW, 'ping -c 1 -W 2 1.1.1.1 >/dev/null && echo ok') === 'ok';
  expect(await waitFor(online, 180_000, 4000), 'R1 is online').toBe(true);
});
