// Main Wi-Fi > 2.4 GHz advanced controls on the Gateway (R1), each verified in UCI, in the running
// hostapd / iw state and with a real client (R2 as STA, pinned to R1's BSSID), then restored.
// W10 radio: channel, width, mode, transmit power | W11 SSID: isolation, 802.11r, MAC filter (client
// refused / allowed) | W12 Revert, Show password, Share QR (no write) | W3b country on every radio (HW-3).
// The 5 GHz radio is left alone: it carries the STA uplink, whose channel it must follow.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sh, uciGet, uciChanges, waitFor } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openBand, keepChanges, clickIfShown } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, COLUMN, rowId, expectColumn } from './lib/dut';

test.describe.configure({ mode: 'serial' });
test.beforeAll(() => {
  expectColumn();
  // On R2 the band runs R2's SSID/key (the Gateway's on an Adopted AP, its own on a Monitored AP).
  SSID = uciGet(DUT, 'wireless.default_radio0.ssid');
  KEY = uciGet(DUT, 'wireless.default_radio0.key');
});
test.afterAll(() => cleanupProbe(PEER));

let KEY = '';
let SSID = '';
const CLIENT_MAC = '02:48:49:4c:00:01';
const bssid = () => sh(DUT, 'cat /sys/class/net/phy0-ap0/address').trim();
const iwInfo = () => sh(DUT, 'iw dev phy0-ap0 info');
const hostapd = (k: string) => sh(DUT, `grep -E "^${k}=" /var/run/hostapd-phy0.conf || true`).trim();
const joins = (mac = '') => probeWifi(PEER, 'phy0', SSID, KEY, 'psk', false, bssid(), mac);

async function openAdvanced(page: Page) {
  await openBand(page, '2.4 GHz');
  const adv = page.locator('.main details', { hasText: 'Advanced radio & access settings' }).first();
  if (!(await adv.evaluate((d) => (d as HTMLDetailsElement).open))) await adv.locator('summary').click();
}

/** Picks the first option whose label starts with `prefix` (labels carry extra text, e.g. MHz / mW). */
async function selectStarting(page: Page, name: RegExp, prefix: string) {
  const sel = page.locator('.main').getByRole('combobox', { name }).first();
  const label = await sel
    .locator('option')
    .evaluateAll((os, p) => os.map((o) => (o.textContent || '').trim()).find((t) => t.startsWith(p as string)), prefix);
  expect(label, `option starting "${prefix}" in ${name}`).toBeTruthy();
  await sel.selectOption({ label: label as string });
}

async function applyKeep(page: Page) {
  await page.locator('.main').getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  await keepChanges(page, 120_000);
  expect(uciChanges(DUT), 'nothing left staged').toBe('');
}

/** R1's 2.4 GHz BSSID as R2 hears it over the air on `mhz` (AP-forced scan from R2's own AP radio). */
const seenOnAir = (mhz: number) =>
  sh(
    PEER,
    `iw dev phy0-ap0 scan freq ${mhz} ap-force 2>/dev/null | grep -A3 "^BSS ${bssid()}" | grep -c "freq: ${mhz}" || true`
  ).trim() !== '0';

// R2 (the probe client) is an Adopted AP whose 2.4 GHz radio runs its own AP on channel 1: its STA
// cannot leave that channel. So the channel move is proven on air (R2 hears R1's beacons on the new
// frequency), and client joins are checked on channel 1.
test(`@mutate @w ${rowId('W10')} 2.4 GHz radio: channel 6 / 40 MHz / 20 dBm on air, mode N joins, restored`, async ({
  page
}) => {
  test.setTimeout(600_000);
  const orig = {
    channel: uciGet(DUT, 'wireless.radio0.channel'),
    htmode: uciGet(DUT, 'wireless.radio0.htmode'),
    txpower: uciGet(DUT, 'wireless.radio0.txpower')
  };
  expect(orig.channel, 'starts on channel 1 (R2 probe channel)').toBe('1');
  await signIn(page, DUT);
  await openAdvanced(page);
  await selectStarting(page, /^Channel/, '6 ');
  await selectStarting(page, /^Width/, '40');
  await selectStarting(page, /^Transmit power/, '20 dBm');
  await applyKeep(page);
  expect(uciGet(DUT, 'wireless.radio0.channel')).toBe('6');
  expect(uciGet(DUT, 'wireless.radio0.htmode')).toBe('HE40');
  expect(uciGet(DUT, 'wireless.radio0.txpower')).toBe('20');
  expect(await waitFor(() => /channel 6 \(2437 MHz\)/.test(iwInfo()), 90_000), iwInfo()).toBe(true);
  expect(await waitFor(() => /txpower 20\.00 dBm/.test(iwInfo()), 60_000), 'radio transmits at 20 dBm').toBe(true);
  expect(await waitFor(() => seenOnAir(2437), 60_000, 5000), 'R2 hears R1 on 2437 MHz').toBe(true);
  proof(rowId('W10'), 'channel, width and power reach the radio and the other router hears it there');
  // 40 MHz on 2.4 GHz is allowed only without overlapping networks (802.11n 20/40 coexistence). When
  // hostapd falls back to 20 MHz, Flux must say so (HW-10) rather than show 40 MHz as if it ran.
  await page.waitForTimeout(5000);
  if (!/width: 40 MHz/.test(iwInfo())) {
    expect(
      sh(DUT, 'logread | grep -c "20/40 MHz operation not permitted" || true').trim(),
      'fallback is hostapd coexistence'
    ).not.toBe('0');
    await page.reload();
    await openAdvanced(page);
    const note = page.locator('.main .live-width');
    await expect(note).toContainText('Running at 20 MHz', { timeout: 30_000 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        localStorage.setItem('flux-theme', t);
        document.documentElement.setAttribute('data-theme', t);
      }, theme);
      for (const w of [320, 375, 1024, 1440]) {
        await page.setViewportSize({ width: w, height: 900 });
        await note.scrollIntoViewIfNeeded();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
          `no sideways scroll @${w}`
        ).toBeLessThanOrEqual(0);
        await page.screenshot({ path: `tests/hil/.results/aria/w10-live-width-${theme}-${w}.png` });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    proof(rowId('W10'), 'the page says so when the radio runs a narrower width than set');
    await page.evaluate(() => {
      localStorage.setItem('flux-theme', 'light');
      document.documentElement.setAttribute('data-theme', 'light');
    });
  }

  // Back to channel 1 (+ 20 MHz) with mode N: HE off in hostapd, HT on, and a client joins.
  await openAdvanced(page);
  await selectStarting(page, /^Channel/, '1 ');
  await selectStarting(page, /^Mode/, 'N');
  await selectStarting(page, /^Width/, '20');
  await applyKeep(page);
  expect(uciGet(DUT, 'wireless.radio0.htmode')).toBe('HT20');
  expect(
    await waitFor(() => hostapd('ieee80211ax') === '' && hostapd('ieee80211n') === 'ieee80211n=1', 90_000),
    'hostapd runs 802.11n without ax'
  ).toBe(true);
  expect(await waitFor(() => seenOnAir(2412), 60_000, 5000), 'R2 hears R1 back on 2412 MHz').toBe(true);
  const j = joins();
  expect(j.joined, j.detail).toBe(true);
  proof(rowId('W10'), 'mode N runs without 802.11ax and a client joins');

  // UI after a reload shows what is saved.
  await page.reload();
  await openAdvanced(page);
  await expect(page.locator('.main').getByRole('combobox', { name: /^Mode/ }).first()).toHaveValue('N');
  proof(rowId('W10'), 'after a reload the page shows the saved mode');

  // Restore: AX, width, driver-default power.
  await selectStarting(page, /^Mode/, 'AX');
  await selectStarting(page, /^Width/, orig.htmode.replace(/^\D+/, ''));
  await selectStarting(page, /^Transmit power/, orig.txpower ? `${orig.txpower} dBm` : 'Driver default');
  await applyKeep(page);
  expect(uciGet(DUT, 'wireless.radio0.channel')).toBe(orig.channel);
  expect(uciGet(DUT, 'wireless.radio0.htmode')).toBe(orig.htmode);
  expect(uciGet(DUT, 'wireless.radio0.txpower'), 'driver default = option removed').toBe(orig.txpower);
  expect(await waitFor(() => hostapd('ieee80211ax') === 'ieee80211ax=1', 90_000)).toBe(true);
  const back = joins();
  expect(back.joined, back.detail).toBe(true);
  proof(rowId('W10'), 'everything back: settings as before and a client joins');
});

test(`@mutate @w ${rowId('W11')} 2.4 GHz SSID: isolation and 802.11r reach hostapd; MAC filter refuses then allows a client`, async ({
  page
}) => {
  test.skip(COLUMN === 'adopted', 'SSID settings are Managed by Gateway on an Adopted AP: W-LOCK-ADP');
  test.setTimeout(600_000);
  const roam0 = uciGet(DUT, 'wireless.default_radio0.ieee80211r') === '1';
  await signIn(page, DUT);
  const main = page.locator('.main');

  // Isolation on, 802.11r off.
  await openAdvanced(page);
  await main.getByRole('checkbox', { name: 'Client isolation' }).check({ force: true });
  await main.getByRole('checkbox', { name: 'Fast roaming (802.11r)' }).uncheck({ force: true });
  await applyKeep(page);
  expect(uciGet(DUT, 'wireless.default_radio0.isolate')).toBe('1');
  // U-FT-OFF-REMOVE: off removes every 802.11r option (HW-55 rule), the same as Mesh Wi-Fi's Seamless roaming.
  for (const o of ['ieee80211r', 'mobility_domain', 'ft_over_ds', 'ft_psk_generate_local']) {
    expect(uciGet(DUT, `wireless.default_radio0.${o}`), `802.11r off: ${o} removed`).toBe('');
  }
  expect(
    await waitFor(() => hostapd('ap_isolate') === 'ap_isolate=1' && hostapd('mobility_domain') === '', 90_000),
    'hostapd: isolation on, no FT'
  ).toBe(true);
  proof(rowId('W11'), 'client isolation and fast roaming off reach hostapd');

  // MAC filter: block the probe client's MAC.
  await openAdvanced(page);
  await main.getByRole('combobox', { name: /^MAC filter/ }).selectOption({ label: 'Block listed MACs' });
  await main.getByPlaceholder('AA:BB:CC:DD:EE:FF').fill(CLIENT_MAC.toUpperCase());
  await main.getByRole('button', { name: 'Add', exact: true }).first().click();
  await applyKeep(page);
  expect(uciGet(DUT, 'wireless.default_radio0.macfilter')).toBe('deny');
  expect(uciGet(DUT, 'wireless.default_radio0.maclist').toLowerCase()).toContain(CLIENT_MAC);
  await page.waitForTimeout(15_000);
  const blocked = joins(CLIENT_MAC);
  expect(blocked.joined, `listed client must be refused: ${blocked.detail}`).toBe(false);
  const other = joins();
  expect(other.joined, `an unlisted client still joins: ${other.detail}`).toBe(true);
  proof(rowId('W11'), 'a blocked device is refused, another one joins');

  // Restore: filter off, isolation off, 802.11r as the DUT had it (on for R1's mesh roaming).
  await openAdvanced(page);
  await main.getByRole('combobox', { name: /^MAC filter/ }).selectOption({ label: 'Off (any device with password)' });
  await main.getByRole('checkbox', { name: 'Client isolation' }).uncheck({ force: true });
  if (roam0) await main.getByRole('checkbox', { name: 'Fast roaming (802.11r)' }).check({ force: true });
  await applyKeep(page);
  expect(['', 'disable']).toContain(uciGet(DUT, 'wireless.default_radio0.macfilter'));
  // HW-55: off = the option removed (the default), never a written '0'.
  expect(uciGet(DUT, 'wireless.default_radio0.isolate'), 'isolation off: option removed').toBe('');
  expect(uciGet(DUT, 'wireless.default_radio0.ieee80211r'), '802.11r as before').toMatch(roam0 ? /^1$/ : /^0?$/);
  expect(
    await waitFor(
      () => (hostapd('mobility_domain') !== '') === roam0 && ['', 'ap_isolate=0'].includes(hostapd('ap_isolate')),
      90_000
    ),
    'hostapd as before'
  ).toBe(true);
  const back = joins(CLIENT_MAC);
  expect(back.joined, `the client joins again once unblocked: ${back.detail}`).toBe(true);
  proof(rowId('W11'), 'unblocked: the device joins again, settings as before');
});

test(`@w ${rowId('W12')} Revert, Show password and Share QR change nothing on the router`, async ({ page }) => {
  test.setTimeout(240_000);
  const before = sh(DUT, 'md5sum /etc/config/wireless');
  await signIn(page, DUT);
  await openBand(page, '2.4 GHz');
  const main = page.locator('.main');
  const ssid = main.getByRole('textbox', { name: 'Network name (SSID)' });
  if (COLUMN === 'adopted') {
    // The name is the Gateway's: shown, not editable. Revert works on what is the access point's own: the radio.
    await expect(ssid).toBeDisabled();
    await expect(ssid).toHaveValue(SSID);
    await openAdvanced(page);
    const power = main.getByRole('combobox', { name: /^Transmit power/ }).first();
    const was = await power.inputValue();
    await selectStarting(page, /^Transmit power/, was === '10' ? '12 dBm' : '10 dBm');
    expect(await power.inputValue()).not.toBe(was);
    await main.getByRole('button', { name: 'Revert', exact: true }).click();
    await expect(power).toHaveValue(was);
    proof(rowId('W12'), 'the name is shown and locked, Revert puts a radio field back');
  } else {
    await ssid.fill('FluxHIL-not-applied');
    await main.getByRole('button', { name: 'Revert', exact: true }).click();
    await expect(ssid).toHaveValue(SSID);
    proof(rowId('W12'), 'Revert puts the fields back');
  }
  const pw = main.getByLabel('Password', { exact: true }).first();
  await expect(pw).toHaveAttribute('type', 'password');
  await main.getByRole('button', { name: 'Show password' }).first().click();
  await expect(pw).toHaveAttribute('type', 'text');
  await expect(pw).toHaveValue(KEY);
  proof(rowId('W12'), 'Show password shows the real password');
  await main.getByRole('button', { name: 'Share QR' }).first().click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toContainText(SSID);
  await expect(dlg.locator('svg, canvas, img').first()).toBeVisible();
  proof(rowId('W12'), 'Share QR shows the network');
  await page.keyboard.press('Escape');
  expect(sh(DUT, 'md5sum /etc/config/wireless')).toBe(before);
  expect(uciChanges(DUT)).toBe('');
  proof(rowId('W12'), 'nothing is written on the router');
});

test(`@mutate @w ${rowId('W3b')} Country set on the 2.4 GHz panel lands on every radio (HW-3)`, async ({ page }) => {
  test.skip(COLUMN === 'adopted', 'Country is Managed by Gateway on an Adopted AP: W-LOCK-ADP');
  test.setTimeout(300_000);
  const c0 = uciGet(DUT, 'wireless.radio1.country') || 'IN';
  // A real change (picking the value already set leaves nothing to apply), then back the same way.
  const other = c0 === 'US' ? 'IN' : 'US';
  for (const c of [other, c0]) {
    await signIn(page, DUT);
    await openAdvanced(page);
    await page
      .locator('.main')
      .getByRole('combobox', { name: /^Country/ })
      .first()
      .selectOption(c);
    await applyKeep(page);
    expect(uciGet(DUT, 'wireless.radio0.country'), `2.4 GHz radio = ${c}`).toBe(c);
    expect(uciGet(DUT, 'wireless.radio1.country'), `5 GHz radio = ${c}`).toBe(c);
    proof(rowId('W3b'), 'the country is saved on every radio');
    expect(
      await waitFor(() => sh(DUT, 'iw reg get | grep -m1 country').includes(c), 60_000, 3000),
      `kernel regdomain ${c}`
    ).toBe(true);
    proof(rowId('W3b'), 'the kernel runs the new country');
  }
});
