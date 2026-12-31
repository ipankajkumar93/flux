// Wi-Fi & Mesh > Main Wi-Fi radio settings on the Gateway (R1). Each Apply is kept and checked in
// hostapd / the kernel; a real client (R2's radio) checks what it can see.
//  W13a (HW-27, decided): OpenWrt 25.12 always runs WMM; Flux shows it read-only "On" and writes no `wmm`.
//  W13b 2.4 GHz radio off → radio0 disabled, phy0-ap0 gone, R2 no longer sees the SSID; on → seen again.
//  W13c 5 GHz Width 40 → htmode VHT40 + hostapd vht_oper_chwidth=0; Mode AX → HE + ieee80211ax=1;
//       Channel 36 → uci channel 36 (the AP follows the Wi-Fi uplink's channel, logged); all back.
//  The 5 GHz radio also carries R1's internet uplink (wwan STA): each change must leave it online.
//  Ends with wireless byte-exact.
// HIL_COLUMN=monitored re-runs W13/W13a on R2 (tests/hil/lib/dut.ts): R1 is the client pinned to R2's
// BSSID; R2 has no Wi-Fi uplink, so nothing follows an uplink channel, and the 5 GHz radio goes back to
// R2's own mode / width / channel; the afterAll puts R2's wireless back byte-exact. On an Adopted AP the
// radio rows are W-RADIO-ADP (s2-adopted-wifi) and Client isolation is the Gateway's: skipped there.
// Unset = the Gateway, exactly as before.
import { test, expect, type Page } from '@playwright/test';
import { mainWifi, sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openBand, keepChanges, clickIfShown } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';

const main = (page: Page) => page.locator('.main');
const conf = (phy: string, key: string) =>
  trySh(DUT, `sed -n 's/^${key}=//p' /var/run/hostapd-${phy}.conf | head -1`) ?? '';
const online = () => trySh(DUT, 'ping -c1 -W2 1.1.1.1 >/dev/null && echo ok') === 'ok';
let wl0 = '';
test.skip(COLUMN === 'adopted', 'Adopted AP radio rows: W-RADIO-ADP (s2-adopted-wifi)');
test.beforeAll(expectColumn);
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  wl0 = sh(DUT, 'uci export wireless');
  expect(online(), 'R1 online at the start').toBe(true);
});
test.afterAll(() => {
  cleanupProbe(PEER);
  if (sh(DUT, 'uci export wireless') !== wl0) {
    console.log('W13 afterAll: restoring wireless');
    sh(DUT, `uci import wireless <<'EOF'\n${wl0}\nEOF\nuci commit wireless; wifi reload; ucode /usr/libexec/flux/ap-revive.uc watch; true`);
  }
  if (ON_AP) {
    expect(sh(DUT, 'uci export wireless'), 'R2 wireless byte-exact').toBe(wl0);
    expect(uciChanges(DUT), 'nothing staged on R2').toBe('');
  }
});

async function apply(page: Page) {
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }));
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000), 'nothing staged').toBe(true);
  expect(await waitFor(online, 120_000), 'the internet works after the change').toBe(true);
}
async function openAdv(page: Page) {
  await page.evaluate(() =>
    document.querySelectorAll('.main details').forEach((d) => ((d as HTMLDetailsElement).open = true))
  );
}

test(`@mutate @w13 ${rowId('W13')} Main Wi-Fi: WMM, radio on/off, 5 GHz width / mode / channel → hostapd + kernel; byte-exact`, async ({
  page
}) => {
  test.setTimeout(1_500_000);
  const ssid24 = uciGet(DUT, 'wireless.default_radio0.ssid');
  const key24 = uciGet(DUT, 'wireless.default_radio0.key');
  // R2's own 5 GHz settings, to go back to at the end (the Gateway goes back to AC / 80 MHz / 149).
  const htmode0 = uciGet(DUT, 'wireless.radio1.htmode');
  const chan0 = uciGet(DUT, 'wireless.radio1.channel') || 'auto';
  // R2 may run no 2.4 GHz SSID of its own (or an open / WPA3-only one): then only uci + iw are checked.
  const has24 = !ON_AP || trySh(DUT, 'iw dev phy0-ap0 info >/dev/null 2>&1 && echo y') === 'y';
  const enc24 = uciGet(DUT, 'wireless.default_radio0.encryption');
  const probeKey: string | null = ON_AP && (enc24 === 'none' || enc24 === 'owe' || !enc24) ? null : key24;
  const probeMgmt: 'psk' | 'sae' = ON_AP && enc24 === 'sae' ? 'sae' : 'psk';
  if (!has24) console.log('W13b: R2 runs no 2.4 GHz SSID: over-the-air part not checked (uci + iw only)');
  await signIn(page, DUT);

  await openBand(page, '2.4 GHz');

  // W13b radio off / on, seen by a real client. R2 (adopted) broadcasts the same SSID: pin R1's BSSID.
  const bssid = has24 ? sh(DUT, 'cat /sys/class/net/phy0-ap0/address').trim() : '';
  await main(page).getByRole('checkbox', { name: 'Enable 2.4 GHz radio' }).uncheck({ force: true });
  await apply(page);
  expect(uciGet(DUT, 'wireless.radio0.disabled')).toBe('1');
  expect(await waitFor(() => !/phy0-ap0/.test(sh(DUT, 'iw dev')), 60_000), 'phy0-ap0 gone').toBe(true);
  if (has24)
    expect(
      probeWifi(PEER, 'phy0', ssid24, probeKey, probeMgmt, false, bssid).seen,
      `${PEER} no longer sees ${DUT}'s 2.4 GHz BSSID ${bssid}`
    ).toBe(false);
  await main(page).getByRole('checkbox', { name: 'Enable 2.4 GHz radio' }).check({ force: true });
  await apply(page);
  expect(uciGet(DUT, 'wireless.radio0.disabled'), 'radio0 on again').not.toBe('1');
  if (has24) {
    expect(await waitFor(() => /phy0-ap0/.test(sh(DUT, 'iw dev')), 60_000), 'phy0-ap0 back').toBe(true);
    const back = probeWifi(
      PEER,
      'phy0',
      ssid24,
      probeKey,
      probeMgmt,
      false,
      sh(DUT, 'cat /sys/class/net/phy0-ap0/address').trim()
    );
    expect(back.seen && back.joined, `${PEER} sees and joins again\n${back.detail}`).toBe(true);
    proof(rowId('W13'), '2.4 GHz off: gone from the air, on: a client joins again');
  }

  // W13c 5 GHz (the uplink radio).
  await openBand(page, '5 GHz');
  const width = main(page)
    .getByRole('combobox')
    .filter({ has: page.getByRole('option', { name: '160 MHz' }) });
  const mode = main(page)
    .getByRole('combobox')
    .filter({ has: page.getByRole('option', { name: 'AX', exact: true }) });
  const chan = main(page)
    .getByRole('combobox')
    .filter({ has: page.getByRole('option', { name: /^36 \(5180 MHz\)/ }) });
  await width.selectOption({ label: '40 MHz' });
  await apply(page);
  expect(uciGet(DUT, 'wireless.radio1.htmode')).toBe('VHT40');
  expect(
    await waitFor(() => conf('phy1', 'vht_oper_chwidth') === '0', 90_000),
    'hostapd 40 MHz (vht_oper_chwidth=0)'
  ).toBe(true);
  expect(await waitFor(online, 120_000), 'uplink online after the width change').toBe(true);
  console.log(`W13 5 GHz at 40: ${trySh(DUT, 'iw dev phy1-ap0 info | grep channel') ?? '-'}`);

  await mode.selectOption({ label: 'AX' });
  await apply(page);
  expect(uciGet(DUT, 'wireless.radio1.htmode')).toMatch(/^HE40$/);
  expect(await waitFor(() => conf('phy1', 'ieee80211ax') === '1', 90_000), 'hostapd ieee80211ax=1').toBe(true);
  proof(rowId('W13'), '5 GHz width 40 and mode AX are what hostapd runs');
  expect(await waitFor(online, 120_000), 'uplink online after the mode change').toBe(true);

  await chan.selectOption({ label: '36 (5180 MHz)' });
  await apply(page);
  expect(uciGet(DUT, 'wireless.radio1.channel')).toBe('36');
  expect(await waitFor(online, 120_000), 'uplink online after the channel change').toBe(true);
  console.log(
    `W13 5 GHz channel 36 saved; the AP runs: ${trySh(DUT, 'iw dev phy1-ap0 info | grep channel') ?? '-'}; STA: ${trySh(DUT, 'iw dev phy1-sta0 info | grep channel') ?? '-'}`
  );
  if (!ON_AP) {
    const at = (dev: string) => /channel (\d+)/.exec(trySh(DUT, `iw dev ${dev} info`) ?? '')?.[1] ?? '';
    expect(
      await waitFor(() => at('phy1-ap0') !== '' && at('phy1-ap0') === at('phy1-sta0'), 90_000),
      "on the uplink's channel"
    ).toBe(true);
    expect(at('phy1-ap0'), 'which is not the saved one').not.toBe('36');
    proof('W13', 'channel 36 is saved while the network follows the uplink');
  }
  if (ON_AP) {
    // R2 has no uplink on 5 GHz: its AP itself runs on 36 (when a 5 GHz SSID is on).
    const ap5 = trySh(DUT, 'iw dev phy1-ap0 info | grep channel');
    if (ap5) {
      expect(
        await waitFor(
          () => /channel 36 \(5180 MHz\)/.test(trySh(DUT, 'iw dev phy1-ap0 info | grep channel') ?? ''),
          90_000
        ),
        'R2 5 GHz AP on channel 36'
      ).toBe(true);
      proof('W13-MON', '5 GHz runs on channel 36');
    }
  }

  if (ON_AP) {
    // Back to R2's own: mode (from its htmode), width (option value = htmode) and channel (value).
    const fam = htmode0.toUpperCase();
    const mode0 = fam.startsWith('EHT')
      ? 'BE'
      : fam.startsWith('HE')
        ? 'AX'
        : fam.startsWith('VHT')
          ? 'AC'
          : fam.startsWith('HT')
            ? 'N'
            : 'Legacy';
    await mode.selectOption(mode0);
    await width.selectOption(htmode0);
    await chan.selectOption(chan0);
    await apply(page);
    expect([uciGet(DUT, 'wireless.radio1.htmode'), uciGet(DUT, 'wireless.radio1.channel') || 'auto']).toEqual([
      htmode0,
      chan0
    ]);
  } else {
    // Back: AC, 80 MHz, channel 149.
    await mode.selectOption({ label: 'AC' });
    await width.selectOption({ label: '80 MHz' });
    await chan.selectOption({ label: '149 (5745 MHz)' });
    await apply(page);
    expect([uciGet(DUT, 'wireless.radio1.htmode'), uciGet(DUT, 'wireless.radio1.channel')]).toEqual(['VHT80', '149']);
  }
  expect(await waitFor(online, 120_000), 'uplink online at the end').toBe(true);
  proof(rowId('W13'), 'the internet works after every change');
  const after = sh(DUT, 'uci export wireless');
  if (after !== wl0) console.log(`W13 wireless differs:\n--- before\n${wl0}\n--- after\n${after}`);
  expect(after, 'wireless byte-exact').toBe(wl0);
  proof(rowId('W13'), 'wireless settings as before at the end');
});

// HW-27 (decided: always on): 25.12 does not read the uci `wmm` option (wifi/ap.uc hardcodes
// wmm_enabled=1), so Flux shows WMM as a read-only "On", and saving the band writes no `wmm`.
/** `exp` with `option <opt> '0'` removed from section `sec` (HW-55 deletes default-off flags it saves). */
const legacyOffRemoved = (exp: string, sec: string, opt: string) =>
  exp.replace(new RegExp(`(config wifi-iface '${sec}'\n(?:\t[^\n]*\n)*?)\toption ${opt} '0'\n`), '$1');

test(`@mutate @w13a ${rowId('W13a')} 2.4 GHz WMM shown read-only On, hostapd wmm_enabled=1, saving writes no wmm`, async ({
  page
}) => {
  test.setTimeout(600_000);
  const wmm0 = uciGet(DUT, 'wireless.default_radio0.wmm');
  // hostapd-phy0.conf exists only while a 2.4 GHz SSID runs.
  const has24 = !ON_AP || trySh(DUT, 'iw dev phy0-ap0 info >/dev/null 2>&1 && echo y') === 'y';
  // Marker: an existing wmm '0' (hostapd ignores it) must survive a Flux save if Flux writes no wmm.
  sh(DUT, "uci set wireless.default_radio0.wmm='0'; uci commit wireless; wifi reload");
  if (has24)
    expect(await waitFor(() => conf('phy0', 'wmm_enabled') === '1', 60_000), 'hostapd ignores wmm 0 (HW-27)').toBe(
      true
    );
  await signIn(page, DUT);
  await openBand(page, '2.4 GHz');
  await openAdv(page);
  const row = main(page).locator('.form-row').filter({ hasText: 'WMM / Wi-Fi QoS' }).first();
  await expect(row.locator('.statechip')).toHaveText('On');
  await expect(row.getByRole('checkbox'), 'no switch that does nothing').toHaveCount(0);
  proof(rowId('W13a'), 'shown as On, without a switch');
  if (has24) {
    expect(conf('phy0', 'wmm_enabled'), 'hostapd runs WMM').toBe('1');
    proof(rowId('W13a'), 'hostapd runs WMM');
  }
  // A real save of the band (Hide off→on→off is not needed: toggle Client isolation and back).
  const iso = main(page).getByRole('checkbox', { name: 'Client isolation' }).first();
  await iso.check({ force: true });
  await apply(page);
  expect(uciGet(DUT, 'wireless.default_radio0.isolate'), 'the save happened').toBe('1');
  expect(uciGet(DUT, 'wireless.default_radio0.wmm'), 'and left wmm alone').toBe('0');
  await openAdv(page);
  await main(page).getByRole('checkbox', { name: 'Client isolation' }).first().uncheck({ force: true });
  await apply(page);
  expect(uciGet(DUT, 'wireless.default_radio0.wmm'), 'Flux saved the band without writing wmm').toBe('0');
  proof(rowId('W13a'), 'saving the band writes no WMM option');
  if (has24) expect(conf('phy0', 'wmm_enabled'), 'hostapd still runs WMM').toBe('1');
  // The Gateway's marker goes back to '1'; R2's to whatever it had (unset = deleted).
  if (!wmm0) sh(DUT, 'uci -q delete wireless.default_radio0.wmm; uci commit wireless; wifi reload');
  else sh(DUT, `uci set wireless.default_radio0.wmm='${wmm0}'; uci commit wireless; wifi reload`);
  // HW-55: isolation off is the option removed, so a legacy isolate '0' on default_radio0 goes away; nothing else changes.
  expect(sh(DUT, 'uci export wireless'), 'wireless byte-exact').toBe(
    legacyOffRemoved(wl0, mainWifi(DUT).replace('wireless.', ''), 'isolate')
  );
});
