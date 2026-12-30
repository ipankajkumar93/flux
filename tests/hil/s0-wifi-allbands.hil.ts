// Wi-Fi & Mesh > Main Wi-Fi > Unified Wi-Fi on the Gateway (R1, R2 adopted): Clear empties the form; Create
// on all bands → one wifi-iface per radio, hostapd broadcasts it on both phys, a real client (R2's
// radio, pinned to R1's BSSID) joins with the key; the SSID chip selects it on a band tab; Edit (new key)
// → the old key fails, the new one joins; Delete SSID from all bands → wireless byte-exact on R1 and R2.
// HIL_COLUMN=monitored re-runs W14 on R2 (tests/hil/lib/dut.ts; R1 is the client pinned to R2's BSSID),
// plus the shared row's Share QR and the Edit dialog's Show password (no write). Unified Wi-Fi is not offered
// on an Adopted AP (W-LOCK-ADP), so the row skips there. Unset = the Gateway, exactly as before.
import { test, expect, type Page } from '@playwright/test';
import { sh, uciChanges, waitFor } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openBand, keepChanges, clickIfShown, pickTab } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';

const SSID = 'FluxHIL-AB';
const KEY1 = 'HilAllBands#2026a';
const KEY2 = 'HilAllBands#2026b';
const main = (page: Page) => page.locator('.main');
// hostapd's own view (iw dev omits the SSID of a second BSS on the mt76 5 GHz radio that also runs a STA).
const vifs = (ip: string) =>
  sh(
    ip,
    `for o in $(ubus list 'hostapd.*' | grep -v '^hostapd$'); do st=$(ubus call $o get_status 2>/dev/null); [ "$(echo "$st" | jsonfilter -e @.ssid)" = '${SSID}' ] && [ "$(echo "$st" | jsonfilter -e @.status)" = ENABLED ] && echo \${o#hostapd.}; done; true`
  )
    .split('\n')
    .filter(Boolean);
let wl1 = '';
let wl2 = '';
test.skip(COLUMN === 'adopted', 'Unified Wi-Fi is not offered on an Adopted AP: W-LOCK-ADP');
test.beforeAll(expectColumn);
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  wl1 = sh(DUT, 'uci export wireless');
  wl2 = sh(PEER, 'uci export wireless');
});
test.afterAll(() => {
  cleanupProbe(PEER);
  if (sh(DUT, 'uci export wireless') !== wl1) {
    console.log(`W14 afterAll: restoring ${DUT} wireless`);
    sh(DUT, `uci import wireless <<'EOF'\n${wl1}\nEOF\nuci commit wireless; wifi reload; true`);
  }
});

async function keep(page: Page) {
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }));
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000), 'nothing staged').toBe(true);
}

test(`@mutate @w14 ${rowId('W14')} Unified Wi-Fi: Clear, Create on all bands, join, chip, Edit key, Delete → byte-exact`, async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await signIn(page, DUT);
  await openBand(page, 'Unified Wi-Fi');
  const name = main(page).getByRole('textbox', { name: 'Network name (SSID)' }).first();
  const pass = main(page).locator('input[type="password"], input[placeholder="Minimum 12 characters"]').first();
  await name.fill(SSID);
  await pass.fill(KEY1);
  await main(page).getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(name, 'Clear empties the name').toHaveValue('');
  await expect(pass, 'Clear empties the password').toHaveValue('');
  proof(rowId('W14'), 'Clear empties the form');

  await name.fill(SSID);
  await pass.fill(KEY1);
  await main(page).getByRole('button', { name: 'Create on all bands' }).click();
  await keep(page);
  const secs = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.ssid='${SSID}'$/\\1/p"`)
    .split('\n')
    .filter(Boolean);
  expect(secs.map((s) => sh(DUT, `uci get wireless.${s}.device`)).sort(), 'one wifi-iface per radio').toEqual([
    'radio0',
    'radio1'
  ]);
  expect(
    await waitFor(() => vifs(DUT).length === 2, 60_000),
    `hostapd broadcasts ${SSID} on both phys (${vifs(DUT).join(',')})`
  ).toBe(true);
  console.log(`W14 ${DUT} vifs: ${vifs(DUT).join(', ')}; ${PEER} vifs: ${vifs(PEER).join(', ') || '(none)'}`);
  const v24 = vifs(DUT).find((v) => v.startsWith('phy0'))!;
  const bssid = sh(DUT, `cat /sys/class/net/${v24}/address`).trim();
  const j1 = probeWifi(PEER, 'phy0', SSID, KEY1, 'psk', false, bssid);
  expect(j1.joined, `${PEER} joins ${DUT}'s ${bssid} with the key\n${j1.detail}`).toBe(true);
  proof(rowId('W14'), 'created on all bands: one network per radio on the air, a client joins');

  // The SSID chip on the 2.4 GHz tab selects it.
  await pickTab(page, '2.4 GHz').click();
  await main(page)
    .locator('button, [role="tab"]')
    .filter({ hasText: new RegExp(`^${SSID}$`) })
    .first()
    .click();
  await expect(main(page).getByRole('textbox', { name: 'Network name (SSID)' }).first()).toHaveValue(SSID);
  proof(rowId('W14'), 'the network is listed on the band tab');

  // Edit: new key.
  await pickTab(page, 'Unified Wi-Fi').click();
  // Only this row's own network: the owner's unified Wi-Fi is in the same list.
  const row = main(page).locator('.shared-row').filter({ hasText: SSID });
  await expect(row).toHaveCount(1);
  if (ON_AP) {
    // Share QR on the shared row: the QR dialog for this SSID, nothing written.
    const md5 = sh(DUT, 'md5sum /etc/config/wireless');
    await row.getByRole('button', { name: 'Share QR', exact: true }).first().click();
    const qr = page.getByRole('dialog', { name: 'Join Shared Wi-Fi via QR Code' });
    await expect(qr).toContainText(SSID);
    await expect(qr.locator('svg, canvas, img').first()).toBeVisible();
    await qr.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(qr).toBeHidden();
    expect(sh(DUT, 'md5sum /etc/config/wireless'), 'Share QR writes nothing').toBe(md5);
  }
  await row.getByRole('button', { name: 'Edit', exact: true }).first().click();
  const dlg = page.getByRole('dialog');
  if (ON_AP) {
    // Show password in the Edit dialog reveals the key the router has.
    const key = dlg.locator('#es-key');
    await expect(key).toHaveAttribute('type', 'password');
    await dlg.getByRole('button', { name: 'Show password' }).click();
    await expect(key).toHaveAttribute('type', 'text');
    await expect(key).toHaveValue(sh(DUT, `uci get wireless.${secs[0]}.key`));
  }
  await dlg
    .locator('input[type="password"], input[type="text"]')
    .filter({ hasNot: page.locator('#es-ssid') })
    .last()
    .fill(KEY2);
  await dlg.getByRole('button', { name: 'Save on all bands' }).click();
  await keep(page);
  expect(
    await waitFor(() => secs.every((s) => sh(DUT, `uci get wireless.${s}.key`) === KEY2), 30_000),
    'new key on both radios'
  ).toBe(true);
  expect(await waitFor(() => vifs(DUT).length === 2, 60_000)).toBe(true);
  const bssid2 = sh(DUT, `cat /sys/class/net/${vifs(DUT).find((v) => v.startsWith('phy0'))}/address`).trim();
  expect(probeWifi(PEER, 'phy0', SSID, KEY1, 'psk', false, bssid2).joined, 'the old key no longer joins').toBe(false);
  const j2 = probeWifi(PEER, 'phy0', SSID, KEY2, 'psk', false, bssid2);
  expect(j2.joined, `the new key joins\n${j2.detail}`).toBe(true);
  proof(rowId('W14'), 'a new password: the old one no longer works, the new one does');

  // Delete from all bands.
  await row.getByRole('button', { name: 'Delete SSID' }).first().click();
  await page
    .getByRole('dialog', { name: /Delete shared Wi-Fi/ })
    .getByRole('button', { name: 'Delete from all bands' })
    .click();
  await keep(page);
  expect(await waitFor(() => vifs(DUT).length === 0, 60_000), 'no longer broadcast').toBe(true);
  const after = sh(DUT, 'uci export wireless');
  if (after !== wl1) console.log(`W14 R1 wireless differs:\n--- before\n${wl1}\n--- after\n${after}`);
  expect(after, `${DUT} wireless byte-exact`).toBe(wl1);
  expect(await waitFor(() => sh(PEER, 'uci export wireless') === wl2, 120_000), `${PEER} wireless as before`).toBe(
    true
  );
  proof(rowId('W14'), 'deleted from all bands: off the air, settings as before');
});
