// Setup Wizard fields WZ1-WZ4 do not use, on the Gateway (R1, R2 adopted):
//  - Step 1 "Show password" reveals the new admin password field (type text), then hides it; the field
//    is emptied again, so the password is not changed.
//  - Step 1 Country / region IN → US: uci country US on every radio, the kernel regdomain US, the
//    uplink stays online (channel 153 is allowed in both).
//  - Step 3 Security on 2.4 GHz → WPA2-PSK: uci encryption psk2, hostapd without SAE, a real client
//    (R2's radio, WPA2) joins and gets a lease; step 3 "Show password" reveals the Wi-Fi password.
//  - A second wizard run puts both back (IN, WPA2/WPA3 Mixed); wireless + system equivalent to the
//    start (option order aside), nothing staged. R2 is not synced in this fresh tab (S-10).
// HIL_COLUMN=monitored runs WZ5-MON on R2's own wizard (tests/hil/lib/dut.ts): the same fields, R2's
// country swapped (IN <-> US) and back, R2's own hostapd; the WPA2 client is R1's 2.4 GHz radio pinned to
// R2's BSSID (no DHCP: R2 hands out no addresses and that client sits on R1 itself). The wizard must leave
// R2's network/dhcp/firewall untouched (Internet via LAN) and R1 untouched (a Monitored AP is its own
// router). The Adopted column skips: country and SSID security are Managed by Gateway there. Unset = R1.
import { test, expect, type Page } from '@playwright/test';
import { sh, trySh, uciGet, uciChanges, uciEquivalent, waitFor } from './lib/router';
import { signIn, openRoute, keepChanges } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.skip(COLUMN === 'adopted', 'Country / Security are Managed by Gateway on an Adopted AP: W-LOCK-ADP');

const main = (page: Page) => page.locator('.main');
const snap = () => ({ wireless: sh(DUT, 'uci export wireless'), system: sh(DUT, 'uci export system') });
const online = () => /[1-9] packets received/.test(trySh(DUT, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');
const conf0 = () => trySh(DUT, 'cat /var/run/hostapd-phy0.conf') ?? '';
/** AP columns: R2's network/dhcp/firewall (the wizard must not touch them on an AP). */
const lanSnap = () => ['network', 'dhcp', 'firewall'].map((c) => sh(DUT, `uci export ${c}`)).join('\n@@@\n');
let s0 = { wireless: '', system: '' };
let r2w = '';
let lan0 = '';
/** The country the row switches to and back from: IN -> US on the Gateway (as before); R2's own the other way if it is US. */
let home = 'IN';
let away = 'US';
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  s0 = snap();
  r2w = sh(PEER, 'uci export wireless');
  if (ON_AP) {
    lan0 = lanSnap();
    home = uciGet(DUT, 'wireless.radio0.country');
    expect(['IN', 'US'], `R2's country (${home}) is one this row can swap`).toContain(home);
    away = home === 'US' ? 'IN' : 'US';
    console.log(`${rowId('WZ5')} R2 country ${home} -> ${away} -> ${home}`);
  } else {
    expect(uciGet(DUT, 'wireless.radio0.country')).toBe('IN');
  }
  expect(uciGet(DUT, 'wireless.default_radio0.encryption')).toBe('sae-mixed');
});
test.afterAll(() => {
  cleanupProbe(PEER); // R2 on the Gateway column, R1 on the AP columns
  for (const c of ['wireless', 'system'] as const) {
    if (!uciEquivalent(sh(DUT, `uci export ${c}`), s0[c])) {
      console.log(`WZ5 afterAll: restoring ${c}`);
      sh(DUT, `uci import ${c} <<'EOF'\n${s0[c]}\nEOF\nuci commit ${c}; true`);
    }
  }
  sh(DUT, 'wifi reload; true');
});

async function wizard(page: Page, country: string, enc: string, peek: boolean) {
  await openRoute(page, 'overview');
  await openRoute(page, 'setup-wizard');
  const m = main(page);
  await expect(m.getByRole('button', { name: /Next: Internet/ })).toBeVisible({ timeout: 30_000 });
  if (peek) {
    const pw = m.getByLabel('New admin password');
    await pw.fill('PeekOnly#2026');
    const row = m.locator('.form-row').filter({ hasText: 'New admin password' });
    await row.getByRole('button', { name: 'Show password' }).click();
    await expect(pw).toHaveAttribute('type', 'text');
    await expect(pw).toHaveValue('PeekOnly#2026');
    await row.getByRole('button', { name: 'Hide password' }).click();
    await expect(pw).toHaveAttribute('type', 'password');
    await pw.fill('');
  }
  await m.locator('.form-row').filter({ hasText: 'Country / region' }).getByRole('combobox').selectOption(country);
  await m.getByRole('button', { name: /Next: Internet/ }).click();
  await m.getByRole('button', { name: /Next: Wi-Fi/ }).click();
  await m.getByRole('button', { name: '2.4 GHz only' }).click();
  await m
    .locator('.form-row')
    .filter({ hasText: /^\s*Security/ })
    .getByRole('combobox')
    .selectOption(enc);
  if (peek) {
    const key = m.getByLabel('Wi-Fi password');
    const row = m.locator('.form-row').filter({ hasText: 'Wi-Fi password' });
    await row.getByRole('button', { name: 'Show password' }).click();
    await expect(key).toHaveAttribute('type', 'text');
    await expect(key).toHaveValue(uciGet(DUT, 'wireless.default_radio0.key'));
  }
  await m.getByRole('button', { name: /Next: Review/ }).click();
  await m.getByRole('button', { name: 'Save & Apply' }).click();
  await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing staged').toBe(true);
}

test(`@mutate @wz5 ${rowId('WZ5')} Wizard Show password, Country / region, Security → regdomain + hostapd + a WPA2 client; back`, async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await signIn(page, DUT);
  await wizard(page, away, 'psk2', true);
  expect(
    trySh(DUT, `ubus call session login '{"username":"root","password":""}'`) ?? '',
    'root password untouched (Show password only peeked)'
  ).toContain('ubus_rpc_session');
  proof(rowId('WZ5'), 'Show password shows the typed password and hides it again, in step 1 and 3');
  proof(rowId('WZ5'), 'the admin password is untouched');
  expect([uciGet(DUT, 'wireless.radio0.country'), uciGet(DUT, 'wireless.radio1.country')], 'every radio').toEqual([
    away,
    away
  ]);
  expect(
    await waitFor(() => new RegExp(`country ${away}`).test(trySh(DUT, 'iw reg get') ?? ''), 60_000),
    `kernel regdomain ${away}`
  ).toBe(true);
  expect(uciGet(DUT, 'wireless.default_radio0.encryption')).toBe('psk2');
  expect(
    await waitFor(() => /^wpa_key_mgmt=.*WPA-PSK/m.test(conf0()) && !/^wpa_key_mgmt=.*SAE/m.test(conf0()), 60_000),
    `hostapd WPA2 only: ${conf0().match(/^wpa_key_mgmt=.*$/m)?.[0]}`
  ).toBe(true);
  expect(await waitFor(() => online(), 90_000, 5000), 'uplink online').toBe(true);
  proof(
    rowId('WZ5'),
    ON_AP
      ? 'the country is on every radio and in the kernel'
      : 'the country is on every radio and in the kernel; the internet stays up'
  );
  const bssid = sh(DUT, "iw dev phy0-ap0 info | sed -n 's/^\\s*addr //p'").trim();
  // AP columns: no DHCP (R2 hands out no addresses; the client radio is on R1, the DHCP server itself).
  const join = probeWifi(
    PEER,
    'phy0',
    uciGet(DUT, 'wireless.default_radio0.ssid'),
    uciGet(DUT, 'wireless.default_radio0.key'),
    'psk',
    !ON_AP,
    bssid
  );
  expect(
    join.joined && (ON_AP || Boolean(join.lease)),
    `a WPA2 client joins ${ON_AP ? 'R2' : 'R1'}: ${join.detail}`
  ).toBe(true);
  proof(rowId('WZ5'), 'WPA2 only is what the radio runs, and a WPA2 client joins');
  expect(sh(PEER, 'uci export wireless'), `${ON_AP ? 'R1' : 'R2'} untouched in this tab (S-10)`).toBe(r2w);
  if (ON_AP) expect(lanSnap(), 'R2 network/dhcp/firewall untouched (Internet via LAN)').toBe(lan0);

  await page.reload();
  await signIn(page, DUT);
  await wizard(page, home, 'sae-mixed', false);
  expect(
    await waitFor(() => new RegExp(`country ${home}`).test(trySh(DUT, 'iw reg get') ?? ''), 60_000),
    `kernel regdomain ${home} again`
  ).toBe(true);
  expect(await waitFor(() => /^wpa_key_mgmt=.*SAE/m.test(conf0()), 60_000), 'SAE back').toBe(true);
  expect(await waitFor(() => online(), 90_000, 5000), 'uplink online').toBe(true);
  if (ON_AP) {
    expect(lanSnap(), 'R2 network/dhcp/firewall untouched (Internet via LAN)').toBe(lan0);
    expect(sh(PEER, 'uci export wireless'), 'R1 untouched').toBe(r2w);
  }
  const now = snap();
  // By design a wizard run that writes a main SSID gives it Flux's main-SSID defaults, 802.11r included
  // (wireless.ts fastRoamingOptions; HW-56 only spares SSIDs it leaves unchanged). R1 already runs them; on an AP
  // whose SSID ran without FT the only accepted difference is those four options added to default_radio0.
  const ft = "\toption ieee80211r '1'\n\toption ft_over_ds '0'\n";
  const exp = { ...s0 };
  if (ON_AP && !/config wifi-iface 'default_radio0'\n(?:\t[^\n]*\n)*?\toption ieee80211r '1'/.test(s0.wireless)) {
    exp.wireless = s0.wireless
      .replace(/(config wifi-iface 'default_radio0'\n(?:\t[^\n]*\n)*)/, `$1${ft}`)
      .replace(/\toption ieee80211r '0'\n(?=(?:\t[^\n]*\n)*\toption ieee80211r '1')/, '');
  }
  for (const c of ['wireless', 'system'] as const) {
    if (now[c] !== exp[c])
      console.log(
        `WZ5 ${c}: ${uciEquivalent(now[c], exp[c]) ? 'only option order differs' : `differs:\n--- expected\n${exp[c]}\n--- now\n${now[c]}`}`
      );
    expect(uciEquivalent(now[c], exp[c]), `${c} as at the start (+ the wizard's 802.11r defaults on an AP)`).toBe(true);
  }
  proof(rowId('WZ5'), 'back again: settings as before');
});
