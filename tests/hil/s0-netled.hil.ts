// LED Config > Internet status light on R1 (Gateway) with R2 following as an Adopted AP (NL1, NL2, NL3), and with R2
// as a Monitored AP (NL4). The light is read from the kernel (/sys/class/leds), never from the page.
// The faults are made on R1 at runtime only (interface down, a firewall table of our own), and R1 undoes them by
// itself after 150 s if this test dies. R1's Wi-Fi uplink is not used by the machine that runs the tests.
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, useGatewayPassword } from './lib/ui';

const COLOURS = ['red', 'green', 'blue'] as const;
type Lamp = Record<(typeof COLOURS)[number], string>;
/** "off", "on" or "blink <ms>" for each colour of the status light. */
function lamp(ip: string): Lamp {
  const out = sh(ip, `for c in ${COLOURS.join(' ')}; do d=/sys/class/leds/$c:status; echo "$c|$(cat $d/brightness)|$(sed 's/.*\\[\\(.*\\)\\].*/\\1/' $d/trigger)|$(cat $d/delay_on 2>/dev/null)"; done`);
  return Object.fromEntries(out.split('\n').map((l) => {
    const [c, b, t, ms] = l.split('|');
    return [c, t === 'timer' ? `blink ${ms}` : b === '0' ? 'off' : 'on'];
  })) as Lamp;
}
// Every colour blinks slowly (user decision 2026-12-27).
const SLOW = 'blink 700';
const GREEN: Lamp = { red: 'off', green: SLOW, blue: 'off' };
const RED: Lamp = { red: SLOW, green: 'off', blue: 'off' };
const YELLOW: Lamp = { red: SLOW, green: SLOW, blue: 'off' };
const PURPLE: Lamp = { red: SLOW, green: 'off', blue: SLOW };
/** No internet, nothing chosen: this router has a blue LED and no yellow one. */
const BLUE: Lamp = { red: 'off', green: 'off', blue: SLOW };
/** The status light as OpenWrt leaves it after start-up on this router: red, steady. */
const OWN: Lamp = { red: 'on', green: 'off', blue: 'off' };
/** How often red and green differ when both blink: 0 = always yellow. In percent of 100 looks over about 5 s. */
const apart = (ip: string) =>
  Number(sh(ip, `ucode -e 'import { readfile } from "fs"; let d = 0; for (let i = 0; i < 100; i++) { let r = +readfile("/sys/class/leds/red:status/brightness"), g = +readfile("/sys/class/leds/green:status/brightness"); if (!r != !g) d++; sleep(50); } print(d);'`));
const same = (a: Lamp, b: Lamp) => COLOURS.every((c) => a[c] === b[c]);
/** Waits for a light and returns after how many seconds it came. */
async function becomes(ip: string, want: Lamp, ms: number, what: string): Promise<number> {
  const t0 = Date.now();
  const ok = await waitFor(() => same(lamp(ip), want), ms, 1000);
  expect(ok, `${what}: want ${JSON.stringify(want)}, light is ${JSON.stringify(lamp(ip))}, state ${trySh(ip, 'cat /tmp/flux-netled.json')}`).toBe(true);
  const s = Math.round((Date.now() - t0) / 1000);
  console.log(`${what}: after ${s} s`);
  return s;
}
const stateOf = (ip: string) => JSON.parse(sh(ip, 'cat /tmp/flux-netled.json')) as { state: string; shows: string; style: string };
const main = (page: Page) => page.locator('.main');
const card = (page: Page) => main(page).locator('.net-led');
const heard = () => trySh(AP, 'cat /etc/flux/netled-gateway') ?? '';
/** Makes a fault on R1; R1 undoes it by itself after 150 s unless mended() was called for it. */
let fault = 0;
function breakIt(cmd: string) {
  const flag = `/tmp/hil-fault-${++fault}`;
  sh(GW, `touch ${flag}; (sleep 150; [ -e ${flag} ] && { rm -f ${flag}; nft delete table inet hilnet; ifup wwan; }) </dev/null >/dev/null 2>&1 & ${cmd}`);
}
function mended(cmd: string) {
  sh(GW, `rm -f /tmp/hil-fault-*; ${cmd}`);
}

const flux: Record<string, string> = {};
test.beforeAll(() => {
  for (const ip of [GW, AP]) {
    expect(uciChanges(ip), `${ip} starts clean`).toBe('');
    flux[ip] = sh(ip, 'uci export flux');
  }
  expect(uciGet(GW, 'network.wwan.proto'), 'R1 uplink').toBe('dhcp');
});
test.afterAll(() => {
  trySh(GW, 'rm -f /tmp/hil-fault-*; nft delete table inet hilnet 2>/dev/null; true');
  for (const ip of [GW, AP]) {
    if (flux[ip] && sh(ip, 'uci export flux') !== flux[ip]) {
      console.log(`NL afterAll: restoring flux on ${ip}`);
      sh(ip, `uci import flux <<'EOF'\n${flux[ip]}\nEOF\nuci commit flux; /etc/init.d/flux-netled restart; true`);
    }
  }
});

const toggle = (page: Page) => card(page).getByRole('checkbox', { name: 'Internet status light' });
async function setLight(page: Page, on: boolean) {
  await toggle(page).setChecked(on, { force: true });
  await expect(page.locator('.toast').filter({ hasText: on ? 'The light shows your internet status' : 'Internet status light turned off' }).first()).toBeVisible({ timeout: 60_000 });
}

test('@mutate @nl @nl1 NL1 Light on by default, Test, red without uplink, off gives the LEDs back, on again', async ({ page }) => {
  test.setTimeout(400_000);
  expect(uciGet(GW, 'flux.netled.enabled'), 'on: by default, or saved as on').not.toBe('0');
  await becomes(GW, GREEN, 30_000, 'NL1 start');
  await signIn(page, GW);
  await openRoute(page, 'led-config');
  await expect(toggle(page)).toBeChecked();

  // Test: every state is really shown on the router.
  await card(page).getByRole('button', { name: 'Test', exact: true }).click();
  const seen = new Set<string>();
  for (let i = 0; i < 18; i++) {
    const l = lamp(GW);
    seen.add(same(l, GREEN) ? 'green' : same(l, BLUE) ? 'blue' : same(l, RED) ? 'red' : JSON.stringify(l));
    await page.waitForTimeout(700);
  }
  console.log(`NL1 test showed: ${[...seen].join(', ')}`);
  for (const c of ['green', 'blue', 'red']) expect([...seen]).toContain(c);
  await becomes(GW, GREEN, 15_000, 'NL1 green again after the test');

  // The connection to the router in front goes: red. Then back: green.
  breakIt('ifdown wwan');
  try {
    expect(await becomes(GW, RED, 60_000, 'NL1 uplink down, red')).toBeLessThanOrEqual(30);
    // R2 reaches its Gateway but not the internet.
    await becomes(AP, BLUE, 60_000, 'NL1 R2 behind it, blue');
  } finally {
    mended('ifup wwan');
  }
  await becomes(GW, GREEN, 90_000, 'NL1 uplink back, green');
  await becomes(AP, GREEN, 60_000, 'NL1 R2 green');

  await setLight(page, false);
  expect(uciGet(GW, 'flux.netled.enabled')).toBe('0');
  expect(await waitFor(() => trySh(GW, 'pgrep -f "net-led.uc run"') === null, 20_000), 'service stopped').toBe(true);
  expect(lamp(GW), 'the light as OpenWrt had it').toEqual(OWN);
  await setLight(page, true);
  await becomes(GW, GREEN, 40_000, 'NL1 on again');
  expect(uciChanges(GW)).toBe('');
});

test('@mutate @nl @nl2 NL2 Router in front answers, internet does not: the chosen yellow; one colour: slow blink, steady when online', async ({ page }) => {
  test.setTimeout(400_000);
  await becomes(GW, GREEN, 30_000, 'NL2 start');
  await signIn(page, GW);
  await openRoute(page, 'led-config');
  // Two LEDs make this one, so it also shows that they blink together.
  await card(page).getByLabel('No internet').selectOption('yellow');
  expect(await waitFor(() => uciGet(GW, 'flux.netled.colour_nonet') === 'yellow', 30_000)).toBe(true);
  const block = `nft -f - <<'EOF'
table inet hilnet {
  chain out { type filter hook output priority -5; oifname != "br-lan" ip daddr != 192.168.0.0/16 drop; }
}
EOF`;
  breakIt(block);
  try {
    expect(await becomes(GW, YELLOW, 60_000, 'NL2 no internet, yellow')).toBeLessThanOrEqual(40);
    expect(stateOf(GW).state).toBe('nonet');
    const off = [apart(GW), apart(GW), apart(GW)];
    console.log(`NL2 red and green apart: ${off.join(', ')} of 100 looks`);
    expect(Math.max(...off), 'red and green blink together').toBeLessThanOrEqual(3);
    await card(page).getByRole('combobox', { name: 'Shown as' }).selectOption('blink');
    await becomes(GW, GREEN, 60_000, 'NL2 one colour, slow');
  } finally {
    mended('nft delete table inet hilnet');
  }
  await becomes(GW, { red: 'off', green: 'on', blue: 'off' }, 60_000, 'NL2 internet back, one colour: steady');
  await card(page).getByRole('combobox', { name: 'Shown as' }).selectOption('colour');
  expect(await waitFor(() => stateOf(GW).style === 'colour', 30_000)).toBe(true);
});

test('@mutate @nl @nl3 NL3 Gateway off / on / blinking: the Adopted AP follows, signed in or not; it cannot turn it off itself', async ({ page, browser }) => {
  test.setTimeout(500_000);
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  await becomes(AP, GREEN, 60_000, 'NL3 start');
  await signIn(page, GW);
  await openRoute(page, 'led-config');

  // Not signed in to R2: it asks its Gateway by itself.
  await setLight(page, false);
  await becomes(AP, OWN, 60_000, 'NL3 R2 not signed in, off (LEDs given back)');
  expect(heard()).toBe('off');
  await setLight(page, true);
  await becomes(AP, GREEN, 60_000, 'NL3 R2 not signed in, on');

  // Its colours too (user decision 2026-12-29).
  await card(page).getByLabel('Internet works').selectOption('purple');
  await becomes(GW, PURPLE, 40_000, 'NL3 Gateway purple');
  await becomes(AP, PURPLE, 60_000, 'NL3 R2 purple as well');
  expect(heard()).toBe('colour:purple,blue,red');
  await card(page).getByLabel('Internet works').selectOption('green');
  await becomes(AP, GREEN, 60_000, 'NL3 R2 green again');

  // Signed in: at once.
  await openRoute(page, 'devices');
  await main(page).getByRole('button', { name: /^Sign in to / }).first().click();
  expect(await useGatewayPassword(page)).toBe(true);
  await openRoute(page, 'led-config');
  await toggle(page).setChecked(false, { force: true });
  await expect(page.locator('.toast').filter({ hasText: 'Your Adopted APs do the same' }).first()).toBeVisible({ timeout: 60_000 });
  expect(await becomes(AP, OWN, 40_000, 'NL3 R2 signed in, off')).toBeLessThanOrEqual(12);
  await setLight(page, true);
  await becomes(AP, GREEN, 40_000, 'NL3 R2 signed in, on');
  await card(page).getByRole('combobox', { name: 'Shown as' }).selectOption('blink');
  expect(await waitFor(() => heard() === 'blink' && stateOf(AP).style === 'blink', 60_000), 'R2 blinking style').toBe(true);

  // On R2 itself: shown as managed, no switch to use.
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const ap = await ctx.newPage();
  await signIn(ap, AP);
  await openRoute(ap, 'led-config');
  await expect(card(ap)).toContainText('Managed by Gateway');
  await expect(toggle(ap)).toBeDisabled();
  await expect(card(ap).getByRole('combobox', { name: 'Shown as' })).toBeDisabled();
  await ctx.close();

  await card(page).getByRole('combobox', { name: 'Shown as' }).selectOption('colour');
  expect(await waitFor(() => heard().startsWith('colour'), 60_000), 'R2 back to colours').toBe(true);
  expect(sh(AP, 'uci export flux'), 'nothing written to R2 settings').toBe(flux[AP]);
});

test('@mutate @nl3left NL3-LEFT After R2 left: the Gateway light no longer decides for it', async ({ page }) => {
  test.setTimeout(300_000);
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is on its own').toBe('standalone');
  await becomes(AP, GREEN, 60_000, 'NL3-LEFT start');
  await signIn(page, GW);
  await openRoute(page, 'led-config');
  await setLight(page, false);
  await page.waitForTimeout(75_000);
  expect(lamp(AP), 'R2 light unchanged').toEqual(GREEN);
  expect(JSON.parse(sh(AP, 'cat /tmp/flux-netled.json')).gateway, 'R2 asks no Gateway').toBeNull();
  await setLight(page, true);
});

test('@mutate @nl4 NL4 Monitored AP: the Gateway light does not change its light or setting', async ({ page }) => {
  test.setTimeout(300_000);
  expect(uciGet(AP, 'flux.mesh.mode'), 'R2 is a Monitored AP').toBe('monitor');
  await becomes(AP, GREEN, 60_000, 'NL4 start');
  await signIn(page, GW);
  await openRoute(page, 'led-config');
  await setLight(page, false);
  await page.waitForTimeout(75_000); // an Adopted AP would have followed twice by now
  expect(lamp(AP), 'R2 light unchanged').toEqual(GREEN);
  expect(sh(AP, 'uci export flux')).toBe(flux[AP]);
  await setLight(page, true);
  const own = await page.context().newPage();
  await signIn(own, AP);
  await openRoute(own, 'led-config');
  await expect(toggle(own), 'its own switch works').toBeEnabled();
});
