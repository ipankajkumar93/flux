// Main Wi-Fi when things go wrong around the change: Flux opened over the very Wi-Fi that is changed (WIFI-11, WIFI-12)
// and an access point that is away during the change (WIFI-13).
// The browser reaches R1 over R1's own Wi-Fi: R2's 2.4 GHz radio joins an extra network of R1, only its traffic to R1
// goes that way, and an SSH tunnel through R2 carries the page. Running state on R2 only; both routers are put back.
import { spawn, type ChildProcess } from 'node:child_process';
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, apBssidOf, expectColumn, rowId } from './lib/dut';
import { signInToAp } from './lib/apSignIn';
import { dropOwnStaged, putBoth, takeBoth, type Both } from './lib/both';
import { proof } from './lib/proof';
import { AP, GW, sh, SSH_OPTS, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { confirmPending, keepChanges, openBand, openRoute, pageText, signIn } from './lib/ui';
import { cleanupProbe, probeWifiHeld, releaseProbe } from './lib/wifiClient';

test.skip(ON_AP, 'the Gateway is the router under test, R2 is the client');
test.beforeAll(() => expectColumn());

const NAME = 'FluxHIL-PATH';
const KEY = 'qv7Rk2mW#z9pLx4';
const MAC = '02:48:11:0a:00:01';
const PORT = 18443;
const ARP = '/proc/sys/net/ipv4/conf/br-lan/arp_ignore';
const main = (page: Page) => page.locator('.main');
let before: Both;
let tunnel: ChildProcess | undefined;
let held: Promise<unknown> | undefined;

test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
});
test.afterEach(async () => {
  tunnel?.kill();
  tunnel = undefined;
  await offWifi();
  putBoth(before);
});

async function offWifi() {
  trySh(
    AP,
    `ip route del ${GW}/32 dev hilsta 2>/dev/null; [ -e /tmp/hil.arp ] && cat /tmp/hil.arp > ${ARP}; rm -f /tmp/hil.arp; true`
  );
  releaseProbe(AP);
  await held;
  held = undefined;
  cleanupProbe(AP);
  trySh(AP, 'rm -f /tmp/hilsta.stop');
}
/** R2 as a client of this network of R1; everything R2 sends to R1 then goes over that Wi-Fi. */
async function onWifi(ssid: string) {
  held = probeWifiHeld(AP, 'phy0', ssid, KEY, 600, MAC, apBssidOf(GW, ssid)).catch((e: Error) => e);
  const lease = () => sh(GW, `awk 'tolower($2) == "${MAC}" { print $3 }' /tmp/dhcp.leases`);
  const joined = () =>
    trySh(AP, "iw dev hilsta station dump 2>/dev/null | grep -q 'authorized:[[:space:]]*yes' && echo yes") === 'yes';
  expect(await waitFor(() => joined() && lease() !== '', 90_000), 'the client joined').toBe(true);
  sh(
    AP,
    `cat ${ARP} > /tmp/hil.arp; echo 1 > ${ARP}; ip addr add ${lease()}/32 dev hilsta 2>/dev/null; ip route replace ${GW}/32 dev hilsta src ${lease()}; ping -c 3 -W 2 ${GW}`
  );
}
async function overWifi(page: Page): Promise<string> {
  tunnel = spawn('ssh', [...SSH_OPTS, '-N', '-L', `${PORT}:${GW}:443`, `root@${AP}`], { stdio: 'ignore' });
  const at = `127.0.0.1:${PORT}`;
  await expect(async () => signIn(page, at)).toPass({ timeout: 60_000 });
  expect(
    sh(
      GW,
      `netstat -tn | grep ':443 ' | grep -c "$(awk 'tolower($2) == "${MAC}" { print $3 }' /tmp/dhcp.leases)" || true`
    ),
    'R1 sees the browser on its Wi-Fi'
  ).not.toBe('0');
  return at;
}
const extraNetwork = () =>
  sh(
    DUT,
    `uci set wireless.hil_p=wifi-iface; uci set wireless.hil_p.device=radio0; uci set wireless.hil_p.mode=ap; uci set wireless.hil_p.network=lan; uci set wireless.hil_p.ssid='${NAME}'; uci set wireless.hil_p.encryption=psk2; uci set wireless.hil_p.key='${KEY}'; uci commit wireless; wifi reload; sleep 12; ucode /usr/libexec/flux/ap-revive.uc watch; true`,
    120_000
  );
const review = async (page: Page) => {
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  const go = page.getByRole('button', { name: 'Apply with rollback timer' });
  const asks = await go.waitFor({ timeout: 8000 }).then(
    () => true,
    () => false
  );
  const said = asks ? (await page.getByRole('dialog').innerText()).replace(/\s+/g, ' ') : '';
  if (asks) await go.click();
  return said;
};

test(`@mutate @wpath ${rowId('WIFI-11')} Renaming the Wi-Fi that Flux is opened over: warned; not rejoined = rolled back; rejoined = kept`, async ({
  page
}) => {
  test.setTimeout(900_000);
  extraNetwork();
  await onWifi(NAME);
  await overWifi(page);
  const rename = async (to: string) => {
    await openRoute(page, 'overview');
    await openBand(page, '2.4 GHz');
    await main(page).getByRole('tab', { name: NAME, exact: true }).click();
    await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).fill(to);
    return review(page);
  };
  const said = await rename(`${NAME}-2`);
  console.log(`WIFI-11 before Apply: "${said || 'nothing'}"`);
  expect(await waitFor(() => uciGet(DUT, 'wireless.hil_p.ssid') === `${NAME}-2`, 40_000), 'the new name is tried').toBe(
    true
  );
  expect(
    await waitFor(() => uciGet(DUT, 'wireless.hil_p.ssid') === NAME, 240_000, 5000),
    'nobody came back: the old name again'
  ).toBe(true);
  proof('WIFI-11', 'not rejoined: the router puts the old name back');
  await offWifi();
  await onWifi(NAME);
  // HW-104: the page is back in contact. The undone change must not wait in its session for the next Apply.
  const clean = await waitFor(() => uciChanges(DUT) === '', 90_000, 3000);
  console.log(`WIFI-11 staged after the page is back: "${uciChanges(DUT)}"`);
  expect.soft(clean, 'nothing of the undone change is left staged').toBe(true);
  proof('WIFI-11', 'back after the rollback: nothing of the undone change is left staged');
  dropOwnStaged(DUT);
  await expect(async () => {
    await page.reload();
    await expect(main(page)).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  await rename(`${NAME}-2`);
  expect(await waitFor(() => uciGet(DUT, 'wireless.hil_p.ssid') === `${NAME}-2`, 40_000)).toBe(true);
  await offWifi();
  expect(await waitFor(() => apBssidOf(GW, `${NAME}-2`) !== '', 40_000), 'on air with the new name').toBe(true);
  await onWifi(`${NAME}-2`);
  await keepChanges(page, 120_000);
  await page.waitForTimeout(5000);
  expect(uciGet(DUT, 'wireless.hil_p.ssid')).toBe(`${NAME}-2`);
  proof('WIFI-11', 'rejoined with the new name in time: Keep works');
  expect(said, 'says that connected devices must join again').toMatch(/join|reconnect|connected/i);
  proof('WIFI-11', 'warned before Apply that connected devices must join again');
});

test('@mutate @wpath WIFI-11 The page is reloaded while a change waits for Keep: undone, and nothing is left staged', async ({
  page
}) => {
  test.setTimeout(600_000);
  extraNetwork();
  await signIn(page, DUT);
  await openBand(page, '2.4 GHz');
  await main(page).getByRole('tab', { name: NAME, exact: true }).click();
  await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).fill(`${NAME}-3`);
  await review(page);
  expect(await waitFor(() => uciGet(DUT, 'wireless.hil_p.ssid') === `${NAME}-3`, 40_000), 'applied').toBe(true);
  await page.reload();
  expect(await waitFor(() => uciGet(DUT, 'wireless.hil_p.ssid') === NAME, 240_000, 5000), 'undone').toBe(true);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000, 3000), `staged: ${uciChanges(DUT)}`).toBe(true);
  proof('WIFI-11', 'page reloaded before Keep: undone, and nothing is left staged');
});

test(`@mutate @wpath ${rowId('WIFI-12')} Turning off the network that Flux is opened over: warned, and back by itself`, async ({
  page
}) => {
  test.setTimeout(900_000);
  extraNetwork();
  await onWifi(NAME);
  await overWifi(page);
  await openBand(page, '2.4 GHz');
  await main(page)
    .getByRole('checkbox', { name: /^Enable 2\.4 GHz radio/ })
    .uncheck({ force: true });
  const said = await review(page);
  console.log(`WIFI-12 before Apply: "${said || 'nothing'}"`);
  expect(said, 'warned with the number of devices').toMatch(/disconnect \d+/);
  proof('WIFI-12', 'warned before the radio goes off');
  expect(await waitFor(() => uciGet(DUT, 'wireless.radio0.disabled') === '1', 40_000), 'off').toBe(true);
  const t0 = Date.now();
  expect(await waitFor(() => uciGet(DUT, 'wireless.radio0.disabled') !== '1', 240_000, 5000), 'back without Keep').toBe(
    true
  );
  console.log(`WIFI-12 back after ${Math.round((Date.now() - t0) / 1000)} s`);
  expect(await waitFor(() => apBssidOf(GW, NAME) !== '', 60_000), 'on air again').toBe(true);
  await offWifi();
  await onWifi(NAME);
  await expect(async () => {
    await page.reload();
    await expect(main(page)).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  expect(await confirmPending(page), 'nothing waits any more').toBe(false);
  proof('WIFI-12', 'nobody can press Keep: the Wi-Fi comes back within the window');
});

test(`@mutate @wpath ${rowId('WIFI-13')} A change while the access point is away: shown as out of sync, then synced by itself`, async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  await signInToAp(page);
  const onAp = (v: string) => sh(AP, `uci show wireless | grep -c "='${v}'" || true`) !== '0';
  try {
    sh(AP, '/etc/init.d/uhttpd stop'); // for R1 the same as switched off: nothing answers
    await openBand(page, '2.4 GHz');
    await main(page).getByRole('button', { name: '+ Add SSID' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Network name (SSID)').fill(NAME);
    await dlg.getByLabel('Password', { exact: true }).fill(KEY);
    await dlg.getByRole('button', { name: 'Create SSID' }).click();
    await keepChanges(page, 180_000);
    await page.waitForTimeout(15_000);
    const said = (await page.locator('.toast').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
    await openRoute(page, 'beacons');
    await page.waitForTimeout(8000);
    const row = (await main(page).locator('tr').filter({ hasText: AP }).allInnerTexts()).join(' ').replace(/\s+/g, ' ');
    console.log(`WIFI-13 after Keep: "${said}"; Beacons: "${row}"`);
    expect(onAp(NAME), 'R2 has not got it').toBe(false);
    expect(`${said} ${row} ${await pageText(page)}`, 'the page says so').toMatch(
      /out of sync|not synced|could not (sync|reach)|offline|unreachable/i
    );
    proof('WIFI-13', 'the access point is away: shown as out of sync');
  } finally {
    sh(AP, '/etc/init.d/uhttpd start; sleep 2; pidof uhttpd');
  }
  const t0 = Date.now();
  expect(await waitFor(() => onAp(NAME), 300_000, 5000), 'R2 has the new network without a manual step').toBe(true);
  console.log(`WIFI-13 synced ${Math.round((Date.now() - t0) / 1000)} s after it came back`);
  proof('WIFI-13', 'back again: synced without a manual step');
});
