// S0 writes, Wi-Fi: Main Wi-Fi changes made in the UI on a standalone router reach hostapd for real,
// and a real client (the other router's radio) can see and join the network with the new key only.
// HIL_COLUMN=monitored re-runs W1 on R2 (tests/hil/lib/dut.ts): R2's own 2.4 GHz SSID under a test name
// (never R1's FluxHIL-24), R1 is the client pinned to R2's BSSID, and the afterAll puts R2's wireless
// back byte-exact (R2's SSIDs are never changed for good). W2/W3 need R1's 5 GHz STA uplink and skip on
// R2. On an Adopted AP every SSID setting is the Gateway's (W-LOCK-ADP), so the file skips there.
// Unset = the Gateway, exactly as before.
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, uciGet, uciChanges, waitFor, runningAps } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openRoute, openBand, keepChanges, clickIfShown, pageNotices } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';

test.describe.configure({ mode: 'serial' });
test.skip(COLUMN === 'adopted', 'SSID settings are Managed by Gateway on an Adopted AP: W-LOCK-ADP');
test.beforeAll(expectColumn);
let wl0 = '';
test.beforeAll(() => {
  wl0 = sh(DUT, 'uci export wireless');
});
test.afterAll(() => {
  cleanupProbe(PEER);
  if (!ON_AP) {
    // The rows run under test names from a factory precondition: the owner's Wi-Fi is always put back.
    if (sh(DUT, 'uci export wireless') !== wl0) {
      console.log('W1 afterAll: restoring R1 wireless as it was');
      sh(
        DUT,
        `uci import wireless <<'EOF'\n${wl0}\nEOF\nuci commit wireless; wifi reload; ucode /usr/libexec/flux/ap-revive.uc watch; sleep 10; true`,
        120_000
      );
    }
    return;
  }
  if (sh(DUT, 'uci export wireless') !== wl0) {
    console.log('W1 afterAll: restoring R2 wireless byte-exact');
    sh(DUT, `uci import wireless <<'EOF'\n${wl0}\nEOF\nuci commit wireless; wifi reload; true`, 120_000);
  }
  expect(sh(DUT, 'uci export wireless'), 'R2 wireless byte-exact').toBe(wl0);
  expect(uciChanges(DUT), 'nothing staged on R2').toBe('');
});

// On R2 a name of its own: R1 keeps broadcasting FluxHIL-24, and a probe must never find R1 instead.
const SSID = ON_AP ? 'FluxHIL-R2W1' : 'FluxHIL-24';
const KEY = 'qv7Rk2mW#z9pLx4';
/** BSSID of the vif that runs `ssid` on the router under test ('' on the Gateway: no pin, as before). */
const pinOf = (ssid: string) => {
  if (!ON_AP) return '';
  const vif =
    runningAps(DUT)
      .split('\n')
      .find((l) => l.endsWith(` ${ssid}`))
      ?.split(' ')[0] ?? '';
  return vif ? sh(DUT, `cat /sys/class/net/${vif}/address`).trim() : '';
};

test(`@mutate @s0w ${rowId('W1')} Main Wi-Fi 2.4 GHz: enable, rename, WPA2/WPA3 key -> hostapd broadcasts, key joins`, async ({
  page
}) => {
  expect(uciChanges(DUT), 'nothing staged before the row').toBe('');
  const gwWifi = sh(GW, 'uci export wireless');
  const gwAir = runningAps(GW);
  // Precondition: the factory 2.4 GHz SSID (open, disabled), so the row always makes a real change.
  sh(
    DUT,
    `uci set wireless.default_radio0.ssid='OpenWrt'; uci set wireless.default_radio0.encryption='none'; uci -q delete wireless.default_radio0.key; uci set wireless.default_radio0.disabled='1'; uci commit wireless; wifi reload`
  );
  expect(await waitFor(() => !runningAps(DUT).includes(SSID), 30_000), 'precondition: SSID off').toBe(true);
  await signIn(page, DUT);
  await openBand(page, '2.4 GHz');
  const main = page.locator('.main');
  await main.getByRole('checkbox', { name: 'Enable this SSID' }).check({ force: true }); // styled switch, input is visually hidden
  await main.getByRole('textbox', { name: 'Network name (SSID)' }).fill(SSID);
  await main.getByRole('combobox', { name: 'Security' }).selectOption({ label: 'WPA2 / WPA3 Mixed · Recommended' });
  await main
    .getByLabel(/password|key/i)
    .and(page.locator('input'))
    .first()
    .fill(KEY); // not the "Show password" button
  await main.getByRole('button', { name: 'Apply', exact: true }).click();
  const risk = page.getByRole('button', { name: 'Apply with rollback timer' });
  await clickIfShown(risk);
  await keepChanges(page, 120_000);

  // Backend: UCI committed, nothing left staged, hostapd really runs the SSID.
  expect(uciGet(DUT, 'wireless.default_radio0.ssid')).toBe(SSID);
  expect(uciGet(DUT, 'wireless.default_radio0.encryption')).toBe('sae-mixed');
  expect(uciGet(DUT, 'wireless.default_radio0.key')).toBe(KEY);
  expect(['', '0']).toContain(uciGet(DUT, 'wireless.default_radio0.disabled'));
  expect(uciChanges(DUT)).toBe('');
  proof(rowId('W1'), 'turned on, renamed and with a key: saved and nothing left staged');
  expect(await waitFor(() => runningAps(DUT).includes(SSID), 60_000), `hostapd runs ${SSID}`).toBe(true);
  proof(rowId('W1'), 'the router broadcasts the new name');

  // Functional: a real client sees it and joins with the key (WPA2 and WPA3), never with a wrong one.
  const pin = pinOf(SSID);
  if (ON_AP) expect(pin, `R2's BSSID for ${SSID}`).toMatch(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/);
  const psk = probeWifi(PEER, 'phy0', SSID, KEY, 'psk', false, pin);
  expect(psk.seen, psk.detail).toBe(true);
  expect(psk.joined, `WPA2 join\n${psk.detail}`).toBe(true);
  const sae = probeWifi(PEER, 'phy0', SSID, KEY, 'sae', false, pin);
  expect(sae.joined, `WPA3 join\n${sae.detail}`).toBe(true);
  const wrong = probeWifi(PEER, 'phy0', SSID, 'wrong-key-123456', 'psk', false, pin);
  expect(wrong.joined, 'a wrong key must not join').toBe(false);
  proof(rowId('W1'), 'WPA2 and WPA3 clients join with the key, a wrong key is refused');

  // UI shows the true state after a reload.
  await page.reload();
  await signIn(page, DUT);
  await openBand(page, '2.4 GHz');
  await expect(main.getByRole('textbox', { name: 'Network name (SSID)' })).toHaveValue(SSID);
  await expect(main.getByRole('checkbox', { name: 'Enable this SSID' })).toBeChecked();
  proof(rowId('W1'), 'after a reload the page shows the saved name and the network on');
  if (ON_AP) {
    expect(sh(GW, 'uci export wireless') === gwWifi, "the Gateway's Wi-Fi settings").toBe(true);
    expect(runningAps(GW), "the Gateway's networks on the air").toBe(gwAir);
    proof('W1-MON', 'the Wi-Fi of the Gateway is not changed');
  }
});

/** The titles of Config Health's country findings. */
const NO_COUNTRY = /no Wi-Fi country set|Wi-Fi country is not set/i;
async function scanHealth(page: Page) {
  await openRoute(page, 'config-health');
  const again = page.locator('.main').getByRole('button', { name: /^Rescan/ });
  await expect(again).toBeEnabled({ timeout: 120_000 });
  await again.click();
  await expect(again).toBeEnabled({ timeout: 120_000 });
}

test('@mutate @s0w W3 Wi-Fi country on 5 GHz: UCI + kernel regdomain; Config Health country finding clears', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row (R2 country: W3b in s0-writes-wifi-adv)');
  expect(uciChanges(GW)).toBe('');
  sh(GW, `for r in radio0 radio1; do uci -q delete wireless.$r.country; done; uci commit wireless; wifi reload`);
  // Not `iw reg get`: the kernel can hold a country from elsewhere (seen 2026-12-29: IN with none saved).
  const running = () => sh(GW, "sed -n 's/^country_code=//p' /var/run/hostapd-phy1.conf 2>/dev/null; true").trim();
  expect(await waitFor(() => running() !== 'IN', 60_000), 'precondition: 5 GHz runs without the country').toBe(true);
  await signIn(page, GW);
  await scanHealth(page);
  await expect(page.locator('.main'), 'without a country Config Health says so').toContainText(NO_COUNTRY, {
    timeout: 60_000
  });
  await openBand(page, '5 GHz');
  const main = page.locator('.main');
  await main.getByText('Advanced radio & access settings').click();
  await main.getByRole('combobox', { name: 'Country / region' }).selectOption('IN');
  await main.getByRole('button', { name: 'Apply', exact: true }).click();
  const risk = page.getByRole('button', { name: 'Apply with rollback timer' });
  await clickIfShown(risk);
  await keepChanges(page, 120_000);

  expect(uciGet(GW, 'wireless.radio1.country')).toBe('IN');
  expect(uciChanges(GW)).toBe('');
  expect(await waitFor(() => running() === 'IN', 60_000), 'the 5 GHz radio runs with the saved country').toBe(true);
  const reg = await waitFor(() => (/country IN/.test(sh(GW, 'iw reg get')) ? sh(GW, 'iw reg get') : ''), 60_000);
  expect(reg, 'kernel regdomain follows the saved country').toMatch(/country IN/);
  proof('W3', 'the saved country is what the radio and the kernel run');
  console.log(
    `W3 radio0.country=[${uciGet(GW, 'wireless.radio0.country')}] radio1.country=[${uciGet(GW, 'wireless.radio1.country')}]`
  );

  // Config Health re-scan must no longer report the country problem as critical.
  await scanHealth(page);
  const health = await page.locator('.main').innerText();
  console.log('W3 health:', health.replace(/\s+/g, ' ').slice(0, 600));
  expect(health).not.toMatch(NO_COUNTRY);
  proof('W3', 'Config Health no longer reports the country');
});

test('@mutate @s0w W2 Main Wi-Fi 5 GHz on the radio with the STA uplink: AP follows the uplink channel, joins', async ({
  page
}) => {
  test.skip(ON_AP, "needs the Gateway's 5 GHz STA uplink; R2 has none");
  const SSID5 = 'FluxHIL-5';
  expect(uciChanges(GW)).toBe('');
  sh(
    GW,
    `uci set wireless.default_radio1.ssid='OpenWrt'; uci set wireless.default_radio1.encryption='none'; uci -q delete wireless.default_radio1.key; uci set wireless.default_radio1.disabled='1'; uci commit wireless; wifi reload`
  );
  expect(await waitFor(() => !runningAps(GW).includes(SSID5), 30_000)).toBe(true);
  const staFreq = sh(GW, `iw dev phy1-sta0 link | awk '/freq:/{print $2}'`);
  expect(staFreq, 'uplink STA is connected').not.toBe('');

  await signIn(page, GW);
  await openBand(page, '5 GHz');
  const main = page.locator('.main');
  const banner = await pageNotices(page).allInnerTexts();
  console.log('W2 uplink banner:', banner.join(' | ') || '(none)');
  expect(banner.join(' | '), 'the page says what else the radio carries').toMatch(
    /Your internet connection also uses 5 GHz/
  );
  proof('W2', 'the page says that the radio also carries the internet');
  await main.getByRole('checkbox', { name: 'Enable this SSID' }).check({ force: true });
  await main.getByRole('textbox', { name: 'Network name (SSID)' }).fill(SSID5);
  await main.getByRole('combobox', { name: 'Security' }).selectOption({ label: 'WPA2 / WPA3 Mixed · Recommended' });
  await main
    .getByLabel(/password|key/i)
    .and(page.locator('input'))
    .first()
    .fill(KEY); // not the "Show password" button
  await main.getByRole('button', { name: 'Apply', exact: true }).click();
  const risk = page.getByRole('button', { name: 'Apply with rollback timer' });
  await clickIfShown(risk);
  await keepChanges(page, 120_000);

  expect(uciGet(GW, 'wireless.default_radio1.ssid')).toBe(SSID5);
  expect(uciChanges(GW)).toBe('');
  expect(await waitFor(() => runningAps(GW).includes(SSID5), 60_000), `hostapd runs ${SSID5}`).toBe(true);
  // The uplink must survive the Wi-Fi reload, and the AP shares its channel.
  expect(
    await waitFor(() => sh(GW, `iw dev phy1-sta0 link | awk '/freq:/{print $2}'`) !== '', 60_000),
    'uplink STA reconnected'
  ).toBe(true);
  proof('W2', 'the uplink is back after the change');
  const apIf = runningAps(GW)
    .split('\n')
    .find((l) => l.endsWith(SSID5))!
    .split(' ')[0];
  const apFreq = sh(GW, `iw dev ${apIf} info | awk '/channel/{print $5}' | tr -d '('`);
  console.log(`W2 sta freq ${staFreq} / ap ${apIf} ${apFreq}`);
  expect(apFreq, "the network is on the uplink's channel").toBe(
    sh(GW, `iw dev phy1-sta0 link | awk '/freq:/{print int($2)}'`)
  );
  proof('W2', 'the network runs on the channel of the uplink');
  // The client is R2's 5 GHz radio: it can join only on the channel R2's own access point uses (running state only).
  const own = JSON.parse(sh(AP, 'ubus call hostapd.phy1-ap0 get_status')) as { freq: number };
  const move = (freq: number) =>
    sh(
      AP,
      `ubus call hostapd.phy1-ap0 switch_chan '{"freq":${freq},"bcn_count":5,"center_freq1":5775,"bandwidth":80,"ht":true,"vht":true,"he":true}'; sleep 4`
    );
  const far = own.freq !== Number(staFreq) && own.freq > 5735 && Number(staFreq) > 5735; // one 80 MHz block: 149-161
  try {
    if (far) move(Number(staFreq));
    const j = probeWifi(AP, 'phy1', SSID5, KEY, 'psk');
    expect(j.joined, `5 GHz WPA2 join\n${j.detail}`).toBe(true);
    proof('W2', 'a client joins on 5 GHz');
  } finally {
    if (far) move(own.freq);
  }
});
