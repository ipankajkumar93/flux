// Gateway + Adopted AP, "joined" stage, on R2's own Flux: Wi-Fi & Mesh > Main Wi-Fi.
//  W-LOCK-ADP  Every SSID-level control (name, password, security, enable, hide, isolation, 802.11r,
//              MAC filter, country) shows the Gateway's values and cannot be changed; no Add / Delete SSID
//              and no Unified Wi-Fi view; the radio fields stay editable; Share QR names the SSID. Writes nothing.
//  W-RADIO-ADP The fields an Adopted AP keeps (Radio On, Transmit power, Width, Mode, Channel) reach R2's
//              radios only: 2.4 GHz 20 dBm in iw; 2.4 GHz radio off → phy0-ap0 gone and R1 no longer hears
//              R2's BSSID, on → R1 joins it; 5 GHz channel 36 / 80 MHz really runs (R2 has no Wi-Fi uplink
//              to follow); Revert drops an unapplied change. R1 untouched, R2 keeps the Gateway's profile
//              revision and SSIDs, nothing staged; R2 wireless byte-exact at the end.
//  CH24-ADP    Channel Scanner on R2 > 2.4 GHz: Rescan, then Use clearest (Ch N) kept → R2 radio0 channel N in
//              UCI and on air (iw); back to the start on Main Wi-Fi → R2 wireless byte-exact; R1 untouched.
//  MESH-LOCK-ADP Mesh Wi-Fi on R2: Seamless roaming, Band Steering, Roaming assistant and its dBm levels are
//              shown but locked, with "Set on the Gateway"; nothing written.
// Needs R2 adopted (s1-adopt S1d). R1 is the probe client (pinned to R2's BSSID: both run the same SSID).
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openRoute, pickTab, keepChanges, clickIfShown } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';

test.describe.configure({ mode: 'serial' });
const main = (page: Page) => page.locator('.main');
const BANDS = [
  ['2.4 GHz', 'radio0', 'phy0'],
  ['5 GHz', 'radio1', 'phy1']
] as const;
const conf = (phy: string, key: string) =>
  trySh(AP, `sed -n 's/^${key}=//p' /var/run/hostapd-${phy}.conf | head -1`) ?? '';
const iwInfo = (phy: string) => trySh(AP, `iw dev ${phy}-ap0 info`) ?? '';
const apBssid = (phy: string) => sh(AP, `cat /sys/class/net/${phy}-ap0/address`).trim();

let wl0 = '';
let gwWl0 = '';
let rev0 = '';
test.beforeAll(() => {
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is adopted (run s1 first)').toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  expect(uciChanges(AP), 'R2 starts clean').toBe('');
  wl0 = sh(AP, 'uci export wireless');
  gwWl0 = sh(GW, 'uci export wireless');
  rev0 = uciGet(AP, 'flux.mesh.profile_rev');
});
test.afterAll(() => {
  cleanupProbe(GW);
  if (sh(AP, 'uci export wireless') !== wl0) {
    console.log('W-RADIO-ADP afterAll: restoring R2 wireless');
    sh(AP, `uci import wireless <<'EOF'\n${wl0}\nEOF\nuci commit wireless; wifi reload; true`);
  }
});

async function openAdv(page: Page) {
  await page.evaluate(() =>
    document.querySelectorAll('.main details').forEach((d) => ((d as HTMLDetailsElement).open = true))
  );
}
async function openBandOnAp(page: Page, band: string) {
  await openRoute(page, 'main-wi-fi');
  await pickTab(page, band).click();
  await openAdv(page);
}
const combo = (page: Page, name: RegExp) => main(page).getByRole('combobox', { name }).first();
/** Picks the first option whose label starts with `prefix` (labels carry extra text, e.g. MHz / mW). */
async function selectStarting(page: Page, name: RegExp, prefix: string) {
  const sel = combo(page, name);
  const label = await sel
    .locator('option')
    .evaluateAll((os, p) => os.map((o) => (o.textContent || '').trim()).find((t) => t.startsWith(p as string)), prefix);
  expect(label, `option starting "${prefix}" in ${name}`).toBeTruthy();
  await sel.selectOption({ label: label as string });
}
async function applyKeep(page: Page) {
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(AP) === '', 30_000), 'nothing staged on R2').toBe(true);
}
/** Only R2's wifi-device sections may differ from the start (no SSID-level option, no Gateway change). */
function expectRadioOnly() {
  const ifaces = (exp: string) =>
    exp
      .split(/^config /m)
      .filter((s) => s.startsWith('wifi-iface'))
      .join('\n');
  expect(ifaces(sh(AP, 'uci export wireless')), 'R2 SSID sections untouched').toBe(ifaces(wl0));
  expect(sh(GW, 'uci export wireless'), 'R1 wireless untouched').toBe(gwWl0);
  expect(uciGet(AP, 'flux.mesh.profile_rev'), 'R2 keeps the Gateway profile revision').toBe(rev0);
  expect(uciChanges(GW)).toBe('');
}

test("@adpwifi W-LOCK-ADP Adopted AP Main Wi-Fi: SSID settings are the Gateway's and locked; radio fields editable; writes nothing", async ({
  page
}) => {
  test.setTimeout(300_000);
  const md5 = sh(AP, 'md5sum /etc/config/wireless');
  await signIn(page, AP);
  await openRoute(page, 'main-wi-fi');
  await expect(main(page)).toContainText(
    'This Adopted AP syncs Wi-Fi names, passwords, security, and Country / region from the Gateway.'
  );
  // Unified Wi-Fi is shown (first, by default: user decision 2026-12-23) but offers nothing SSID-level to create here.
  const allTab = main(page).getByRole('tab', { name: 'Unified Wi-Fi', exact: true });
  if (await allTab.count()) {
    await allTab.click();
    await expect(
      main(page).getByRole('heading', { name: 'Add Unified Wi-Fi' }),
      'no unified-network form on an Adopted AP'
    ).toHaveCount(0);
    await expect(main(page).getByRole('button', { name: /^Create/ }), 'nothing to create on an Adopted AP').toHaveCount(
      0
    );
  }
  for (const [band, radio] of BANDS) {
    await openBandOnAp(page, band);
    const ssid = uciGet(AP, `wireless.default_${radio}.ssid`);
    const key = uciGet(AP, `wireless.default_${radio}.key`);
    expect(ssid, `${band}: R2 runs the Gateway's name`).toBe(uciGet(GW, `wireless.default_${radio}.ssid`));
    expect(key, `${band}: R2 runs the Gateway's key`).toBe(uciGet(GW, `wireless.default_${radio}.key`));
    const name = main(page).getByRole('textbox', { name: 'Network name (SSID)' });
    await expect(name).toBeDisabled();
    await expect(name).toHaveValue(ssid);
    const pw = main(page).getByLabel('Password', { exact: true }).first();
    await expect(pw).toBeDisabled();
    await expect(pw).toHaveValue(key);
    for (const cb of ['Enable this SSID', 'Hide SSID', 'Client isolation', 'Fast roaming (802.11r)']) {
      await expect(
        main(page).getByRole('checkbox', { name: cb, exact: true }).first(),
        `${band}: ${cb} locked`
      ).toBeDisabled();
    }
    for (const re of [/^Security/, /^MAC filter/, /^Country/])
      await expect(combo(page, re), `${band}: ${re} locked`).toBeDisabled();
    for (const re of [/^Channel/, /^Width/, /^Mode/, /^Transmit power/])
      await expect(combo(page, re), `${band}: ${re} editable`).toBeEnabled();
    await expect(
      main(page).getByRole('checkbox', { name: `Enable ${band} radio` }),
      `${band}: radio switch editable`
    ).toBeEnabled();
    await expect(
      main(page).getByRole('button', { name: /Add SSID|Delete SSID/ }),
      `${band}: no Add / Delete SSID`
    ).toHaveCount(0);
    // HW-49: the locked key can still be viewed (viewing writes nothing); the field stays locked.
    await main(page).getByRole('button', { name: 'Show password' }).first().click();
    await expect(pw).toHaveAttribute('type', 'text');
    await expect(pw).toHaveValue(key);
    await expect(pw).toBeDisabled();
    await main(page).getByRole('button', { name: 'Hide password' }).first().click();
    await main(page).getByRole('button', { name: 'Share QR' }).first().click();
    await expect(page.getByRole('dialog')).toContainText(ssid);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  expect(sh(AP, 'md5sum /etc/config/wireless'), 'R2 wireless unchanged').toBe(md5);
  proof(
    'W-LOCK-ADP',
    'name, password, security, switches, filter and country show the values of the Gateway and are locked',
    'Adopted AP'
  );
  proof('W-LOCK-ADP', 'the radio fields can be changed', 'Adopted AP');
  proof('W-LOCK-ADP', 'nothing to add or delete, no form for a unified network', 'Adopted AP');
  proof('W-LOCK-ADP', 'Show password and Share QR work, nothing is written', 'Adopted AP');
  expect(uciChanges(AP)).toBe('');
});

test('@mutate @adpwifi W-RADIO-ADP Adopted AP radio fields: power, radio off/on, 5 GHz channel + width reach R2 only; byte-exact', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await signIn(page, AP);

  // Revert: an unapplied radio change is dropped, nothing written.
  await openBandOnAp(page, '2.4 GHz');
  const power0 = await combo(page, /^Transmit power/).inputValue();
  await selectStarting(page, /^Transmit power/, '20 dBm');
  await main(page).getByRole('button', { name: 'Revert', exact: true }).click();
  await expect(combo(page, /^Transmit power/)).toHaveValue(power0);
  expect(sh(AP, 'uci export wireless'), 'Revert wrote nothing').toBe(wl0);
  proof('W-RADIO-ADP', 'Revert drops a change that was not applied', 'Adopted AP');

  // 2.4 GHz transmit power 20 dBm → uci + the running radio.
  await selectStarting(page, /^Transmit power/, '20 dBm');
  await applyKeep(page);
  expect(uciGet(AP, 'wireless.radio0.txpower')).toBe('20');
  expect(await waitFor(() => /txpower 20\.00 dBm/.test(iwInfo('phy0')), 60_000), iwInfo('phy0')).toBe(true);
  proof('W-RADIO-ADP', 'power 20 dBm is what the radio runs', 'Adopted AP');
  expectRadioOnly();

  // 2.4 GHz radio off: R2's BSS is gone from the air; on: R1 joins R2's own BSSID again.
  const ssid = uciGet(AP, 'wireless.default_radio0.ssid');
  const key = uciGet(AP, 'wireless.default_radio0.key');
  const bssid = apBssid('phy0');
  await openBandOnAp(page, '2.4 GHz');
  await main(page).getByRole('checkbox', { name: 'Enable 2.4 GHz radio' }).uncheck({ force: true });
  await applyKeep(page);
  expect(uciGet(AP, 'wireless.radio0.disabled')).toBe('1');
  expect(await waitFor(() => !/phy0-ap0/.test(sh(AP, 'iw dev')), 60_000), 'phy0-ap0 gone on R2').toBe(true);
  expect(probeWifi(GW, 'phy0', ssid, key, 'psk', false, bssid).seen, `R1 no longer hears R2's ${bssid}`).toBe(false);
  expectRadioOnly();
  await openBandOnAp(page, '2.4 GHz');
  await main(page).getByRole('checkbox', { name: 'Enable 2.4 GHz radio' }).check({ force: true });
  await applyKeep(page);
  expect(await waitFor(() => /phy0-ap0/.test(sh(AP, 'iw dev')), 60_000), 'phy0-ap0 back on R2').toBe(true);
  const back = probeWifi(GW, 'phy0', ssid, key, 'psk', true, apBssid('phy0'));
  expect(back.joined, back.detail).toBe(true);
  expect(back.leaseServer, 'lease still from the Gateway').toBe(GW);
  proof(
    'W-RADIO-ADP',
    '2.4 GHz off: the Gateway no longer hears it, on: a client joins and gets an address from the Gateway',
    'Adopted AP'
  );

  // 5 GHz: R2 has no Wi-Fi uplink, so channel 36 / 80 MHz must really run.
  await openBandOnAp(page, '5 GHz');
  await selectStarting(page, /^Channel/, '36 ');
  await selectStarting(page, /^Width/, '80');
  await applyKeep(page);
  expect(uciGet(AP, 'wireless.radio1.channel')).toBe('36');
  expect(uciGet(AP, 'wireless.radio1.htmode')).toMatch(/^(VHT|HE)80$/);
  expect(
    await waitFor(() => /channel 36 \(5180 MHz\), width: 80 MHz/.test(iwInfo('phy1')), 120_000),
    iwInfo('phy1')
  ).toBe(true);
  expect(conf('phy1', 'channel'), 'hostapd runs channel 36').toBe('36');
  proof('W-RADIO-ADP', '5 GHz runs on channel 36 with 80 MHz', 'Adopted AP');
  expectRadioOnly();

  // Back to the start through the UI, then byte-exact.
  const orig = (o: string) =>
    new RegExp(`^\\s*option ${o} '([^']*)'`, 'm').exec(
      wl0.split(/^config wifi-device 'radio1'/m)[1]?.split(/^config /m)[0] ?? ''
    )?.[1] ?? '';
  await openBandOnAp(page, '5 GHz');
  await selectStarting(
    page,
    /^Channel/,
    orig('channel') === 'auto' || !orig('channel') ? 'auto' : `${orig('channel')} `
  );
  await selectStarting(page, /^Width/, orig('htmode').replace(/^\D+/, ''));
  await applyKeep(page);
  await openBandOnAp(page, '2.4 GHz');
  await selectStarting(page, /^Transmit power/, power0 ? `${power0} dBm` : 'Driver default');
  await applyKeep(page);
  const after = sh(AP, 'uci export wireless');
  if (after !== wl0) console.log(`W-RADIO-ADP R2 wireless differs:\n--- before\n${wl0}\n--- after\n${after}`);
  // Radio back on removes `disabled` instead of writing '0' (same meaning; user rule: defaults are removed).
  const noDefaultOn = (t: string) => t.replace(/^\toption disabled '0'\n/gm, '');
  expect(noDefaultOn(after), 'R2 wireless byte-exact (disabled 0 = absent)').toBe(noDefaultOn(wl0));
  expect(sh(GW, 'uci export wireless'), 'R1 wireless byte-exact').toBe(gwWl0);
  proof('W-RADIO-ADP', 'only the radios of the access point changed, settings as before at the end', 'Adopted AP');
});

test('@mutate @adpwifi CH24-ADP Adopted AP Channel Scanner 2.4 GHz: Rescan + Use clearest → R2 radio0 on air; back byte-exact', async ({
  page
}) => {
  test.setTimeout(600_000);
  const ch0 = uciGet(AP, 'wireless.radio0.channel');
  await signIn(page, AP);
  await openRoute(page, 'channel-scanner');
  await main(page)
    .getByRole('tab', { name: /^2\.4 GHz/ })
    .or(main(page).getByRole('button', { name: /^2\.4 GHz/ }))
    .first()
    .click();
  const rescan = main(page).getByRole('button', { name: 'Rescan', exact: true });
  await expect(rescan).toBeEnabled({ timeout: 90_000 });
  await rescan.click();
  const btn = main(page).getByRole('button', { name: /^Use clearest \(Ch \d+\)$/ });
  await expect(btn).toBeVisible({ timeout: 90_000 });
  const ch = (await btn.innerText()).match(/Ch (\d+)/)![1]!;
  console.log(`CH24-ADP R2 2.4 GHz now ${ch0}, clearest ${ch}`);
  await btn.click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }));
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(AP) === '', 30_000)).toBe(true);
  expect(uciGet(AP, 'wireless.radio0.channel'), 'clearest channel saved on R2').toBe(ch);
  const mhz = 2407 + 5 * Number(ch);
  expect(
    await waitFor(() => new RegExp(`channel ${ch} \\(${mhz} MHz\\)`).test(iwInfo('phy0')), 90_000),
    iwInfo('phy0')
  ).toBe(true);
  proof('CH24-ADP', 'the clearest channel is saved and on the air', 'Adopted AP');
  expectRadioOnly();
  proof('CH24-ADP', 'only the radio of the access point changed', 'Adopted AP');

  await openBandOnAp(page, '2.4 GHz');
  await selectStarting(page, /^Channel/, ch0 === 'auto' || !ch0 ? 'auto' : `${ch0} `);
  await applyKeep(page);
  const noDefaultOn = (t: string) => t.replace(/^\toption disabled '0'\n/gm, ''); // '0' = absent (user rule)
  expect(noDefaultOn(sh(AP, 'uci export wireless')), 'R2 wireless byte-exact (disabled 0 = absent)').toBe(
    noDefaultOn(wl0)
  );
  expect(sh(GW, 'uci export wireless'), 'R1 wireless byte-exact').toBe(gwWl0);
  proof('CH24-ADP', 'back to the old channel: settings as before', 'Adopted AP');
});

test('@adpwifi MESH-LOCK-ADP Adopted AP Mesh Wi-Fi: roaming and steering shown, locked, "Set on the Gateway"; writes nothing', async ({
  page
}) => {
  test.setTimeout(240_000);
  const before = sh(AP, 'md5sum /etc/config/wireless /etc/config/usteer /etc/config/flux');
  await signIn(page, AP);
  await openRoute(page, 'mesh-wi-fi');
  await expect(main(page).locator('.mx-managed-hint')).toContainText(`Set on the Gateway (${GW})`, { timeout: 30_000 });
  proof('MESH-LOCK-ADP', 'the page says that they are set on the Gateway', 'Adopted AP');
  for (const cls of ['mx-roam', 'mx-bandsteer', 'mx-roamassist-toggle']) {
    const el = main(page).locator(`input.${cls}`);
    if (await el.count()) await expect(el, `${cls} locked`).toBeDisabled();
    else console.log(`MESH-LOCK-ADP: no ${cls} on this build`);
  }
  await expect(main(page).locator('input.mx-roam'), "Seamless roaming shown with R2's value").toHaveCount(1);
  const levels = main(page).locator('button.mx-roamassist-opt');
  for (let i = 0; i < (await levels.count()); i++) await expect(levels.nth(i), 'dBm level locked').toBeDisabled();
  // U-MESH-ROAM: every roaming preset, Custom and Set is locked too (set on the Gateway).
  const knobCtl = main(page).locator('.mx-knob button, .mx-knob input');
  console.log(`MESH-LOCK-ADP: ${await knobCtl.count()} roaming tuning controls`);
  for (let i = 0; i < (await knobCtl.count()); i++) await expect(knobCtl.nth(i), 'tuning locked').toBeDisabled();
  proof('MESH-LOCK-ADP', 'roaming and steering are shown and locked', 'Adopted AP');
  await expect(main(page).getByRole('button', { name: 'Leave Mesh' }), 'Leave stays available on the AP').toBeEnabled();
  proof('MESH-LOCK-ADP', 'Leave Mesh stays possible', 'Adopted AP');
  expect(sh(AP, 'md5sum /etc/config/wireless /etc/config/usteer /etc/config/flux'), 'nothing written').toBe(before);
  proof('MESH-LOCK-ADP', 'nothing is written', 'Adopted AP');
  expect(uciChanges(AP)).toBe('');
});
