// Security & Firewall > Parental Controls > People on the Gateway (R1). A real client (R2's 2.4 GHz
// radio as a phone, MAC 02:48:11:00:00:09) is the person's device:
//  - Add person "HILKid" with that device → flux `person` section (name + MAC) committed.
//  - Pause → flux `pause` (until 0) + fw4 drops the MAC: the client still joins and gets a lease but
//    cannot reach the internet; Resume → it can again.
//  - Remove → person + pause gone; flux and firewall byte-exact; fw4 has no rule for the MAC.
// HIL_COLUMN=monitored re-runs PC2 on R2 (tests/hil/lib/dut.ts). R2's DHCP is off and it only bridges its
// Wi-Fi to the LAN (R1 routes), so a pause on R2 could not stop a device's internet. Since HW-57
// (U-MON-DHCPOFF) Parental Controls on R2 says pauses are set on the Gateway (link) and Pause is disabled.
// PC2-MON holds a real client on R2's own 2.4 GHz SSID (R1's radio), then asserts: the notice on both tabs
// ("Parental rules are set on the Gateway.") with the Gateway link; the client's Pause Internet, Block
// Internet, schedule and bandwidth-limit switches disabled in Parental Controls and in the Devices drawer
// (U-MON-DHCPOFF-2); no flux person / pause, no firewall rule or nft rule for the MAC on R2; R2 flux +
// firewall byte-exact.
// PC3 is a Gateway row (signs R2 in from R1). Adopted: skipped (Parental is a Gateway-only page there).
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { probeWifi, probeWifiHeld, cleanupProbe } from './lib/wifiClient';

test.skip(COLUMN === 'adopted', 'Parental Controls is a Gateway-only page on an Adopted AP (U-AP-MANAGED)');
test.beforeAll(expectColumn);

const MAC = '02:48:11:00:00:09';
const main = (page: Page) => page.locator('.main');
const snap = () => ({ flux: sh(DUT, 'uci export flux'), firewall: sh(DUT, 'uci export firewall') });
const nftHasMac = () => (trySh(DUT, 'nft list ruleset') ?? '').toLowerCase().includes(MAC);
const reach = () => {
  const bssid = sh(DUT, "iw dev phy0-ap0 info | sed -n 's/^\\s*addr //p'").trim();
  return probeWifi(PEER, 'phy0', uciGet(DUT, 'wireless.default_radio0.ssid'), uciGet(DUT, 'wireless.default_radio0.key'), 'psk', true, bssid, MAC, { internet: '1.1.1.1' });
};
let s0 = { flux: '', firewall: '' };
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  s0 = snap();
});
test.afterAll(() => {
  cleanupProbe(PEER);
  const now = snap();
  for (const c of ['flux', 'firewall'] as const) {
    if (now[c] !== s0[c]) {
      console.log(`PC2 afterAll: restoring ${c}`);
      sh(DUT, `uci import ${c} <<'EOF'\n${s0[c]}\nEOF\nuci commit ${c}; true`);
    }
  }
  sh(DUT, 'fw4 reload >/dev/null 2>&1; true');
});

test(`@mutate @pc2 ${rowId('PC2')} People: Add person, Pause → the device loses internet, Resume → back; Remove → byte-exact`, async ({ page }) => {
  test.setTimeout(900_000);
  if (ON_AP) return monitoredPc2(page);
  const r0 = reach();
  expect(r0.lease && r0.reach.internet === true, `before: online (${r0.detail})`).toBe(true);

  // The form offers the devices that are on the network now: keep the client there meanwhile.
  const held = probeWifiHeld(PEER, 'phy0', uciGet(DUT, 'wireless.default_radio0.ssid'), uciGet(DUT, 'wireless.default_radio0.key'), 150, MAC);
  expect(await waitFor(() => (trySh(DUT, 'iw dev phy0-ap0 station dump') ?? '').includes(MAC), 90_000, 3000), 'client on the DUT').toBe(true);
  await signIn(page, DUT);
  const pick = main(page).locator('label.pp-check').filter({ hasText: new RegExp(MAC, 'i') }).locator('input');
  await expect(async () => {
    await openRoute(page, 'map');
    await openRoute(page, 'parental');
    await main(page).getByRole('tab', { name: 'People' }).click();
    await main(page).getByRole('button', { name: 'Add person' }).click();
    await expect(pick).toHaveCount(1, { timeout: 5000 });
  }).toPass({ timeout: 90_000 });
  await main(page).getByPlaceholder('e.g. Maya').fill('HILKid');
  await pick.check();
  await main(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Person saved.' }).first()).toBeVisible({ timeout: 30_000 });
  const pid = sh(DUT, `uci show flux | sed -n "s/^flux\\.\\([^.]*\\)\\.name='HILKid'$/\\1/p"`).trim();
  expect(pid, 'person section').not.toBe('');
  expect(sh(DUT, `uci -q get flux.${pid}.mac || true`).toUpperCase()).toContain(MAC.toUpperCase());
  expect(uciChanges(DUT)).toBe('');
  cleanupProbe(PEER);
  await held.catch(() => undefined);

  // The only person on the router, so the People panel's buttons are its own.
  const kid = main(page).locator('.pp-acts').first();
  await kid.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Internet paused for HILKid.' }).first()).toBeVisible({ timeout: 60_000 });
  expect(uciGet(DUT, `flux.pause_${pid}.until`)).toBe('0');
  expect(await waitFor(() => nftHasMac(), 30_000), 'fw4 has a rule for the MAC').toBe(true);
  const r1 = reach();
  console.log(`PC2 paused: lease=${r1.lease} internet=${r1.reach.internet}`);
  expect(r1.lease, 'still gets an address').not.toBe('');
  expect(r1.reach.internet, 'no internet while paused').toBe(false);

  await kid.getByRole('button', { name: 'Resume' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Internet resumed for HILKid.' }).first()).toBeVisible({ timeout: 60_000 });
  const r2 = reach();
  expect(r2.reach.internet, 'internet back').toBe(true);

  await kid.getByRole('button', { name: 'Remove' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Remove|Delete/ }).last(), 5000);
  await expect(page.locator('.toast').filter({ hasText: /Removed HILKid/ }).first()).toBeVisible({ timeout: 60_000 });
  expect(await waitFor(() => !nftHasMac(), 30_000), 'no fw4 rule left for the MAC').toBe(true);
  expect(uciChanges(DUT)).toBe('');
  const now = snap();
  for (const c of ['flux', 'firewall'] as const) if (now[c] !== s0[c]) console.log(`PC2 ${c} differs:\n--- start\n${s0[c]}\n--- now\n${now[c]}`);
  expect(now, 'flux + firewall byte-exact').toEqual(s0);
});

// PC3: in a fresh tab R2 is not signed in, so Parental Controls says so and offers "Sign in to <R2>".
// It opens R2's sign-in (Gateway password, one click); back on Parental Controls the note is gone.
test('@pc3 PC3 Parental "Sign in to <Adopted AP>" signs R2 in; the not-signed-in note goes away', async ({ browser }) => {
  test.skip(ON_AP, 'Gateway row: signs R2 in from R1');
  test.setTimeout(300_000);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await signIn(page, GW);
  await openRoute(page, 'parental');
  const note = main(page).locator('.pc-note').filter({ hasText: 'Not signed in to' });
  await expect(note).toBeVisible({ timeout: 60_000 });
  await note.getByRole('button', { name: /^Sign in to / }).click();
  await page.getByRole('button', { name: 'Use my Gateway password' }).click({ timeout: 30_000 });
  await clickIfShown(main(page).getByRole('button', { name: 'Connect', exact: true }), 5000);
  await openRoute(page, 'map');
  await openRoute(page, 'parental');
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText('Parental Controls');
  await expect(note, 'R2 signed in').toHaveCount(0, { timeout: 60_000 });
  expect(uciChanges(GW)).toBe('');
  expect(uciChanges(AP)).toBe('');
  await ctx.close();
});

/** PC2 on a Monitored AP with DHCP off (HW-57): Gateway notice, Pause disabled everywhere, nothing written. */
async function monitoredPc2(page: Page) {
  expect(uciGet(DUT, 'dhcp.lan.ignore'), 'precondition: R2 hands out no addresses').toBe('1');
  const held = probeWifiHeld(PEER, 'phy0', uciGet(DUT, 'wireless.default_radio0.ssid'), uciGet(DUT, 'wireless.default_radio0.key'), 240, MAC);
  expect(await waitFor(() => (trySh(DUT, 'iw dev phy0-ap0 station dump') ?? '').includes(MAC), 90_000, 3000), 'client on R2').toBe(true);
  await signIn(page, DUT);
  const notice = main(page).getByRole('note').filter({ hasText: 'Parental rules are set on the Gateway.' });
  const gwLink = notice.getByRole('link', { name: `Open the Gateway (${PEER}) ↗` });
  const device = main(page).locator('button.devrow2').filter({ hasText: new RegExp(MAC, 'i') });
  await expect(async () => {
    await openRoute(page, 'map');
    await openRoute(page, 'parental');
    await expect(device).toHaveCount(1, { timeout: 5000 });
  }).toPass({ timeout: 90_000 });
  await expect(notice, 'Gateway notice').toBeVisible();
  expect(await gwLink.getAttribute('href'), 'the notice opens the Gateway').toMatch(new RegExp(`^https?://${PEER.replace(/\./g, '\\.')}/`));
  await device.click();
  const TIP = 'Parental rules are set on the Gateway.';
  const pause = main(page).getByRole('button', { name: 'Pause Internet' });
  await expect(pause, 'Parental: Pause Internet disabled').toBeDisabled();
  await expect(pause).toHaveAttribute('title', TIP);
  // U-MON-DHCPOFF-2: Block, the schedule and the bandwidth limit cannot be added either (the client has none).
  const block = main(page).getByRole('button', { name: 'Block Internet' });
  await expect(block, 'Parental: Block Internet disabled').toBeDisabled();
  await expect(block).toHaveAttribute('title', TIP);
  await expect(main(page).getByRole('checkbox', { name: 'Enable parental schedule' }), 'schedule cannot be turned on').toBeDisabled();
  await expect(main(page).getByRole('checkbox', { name: 'Enable bandwidth limit' }), 'limit cannot be turned on').toBeDisabled();
  await expect(main(page).getByRole('button', { name: 'Save schedule' })).toBeDisabled();
  await main(page).getByRole('tab', { name: 'People' }).click();
  await expect(notice, 'notice on the People tab too').toBeVisible();

  // The Devices drawer's Pause Internet is disabled too.
  await openRoute(page, 'devices');
  const devRow = main(page).locator('tbody tr').filter({ hasText: MAC.toUpperCase() });
  await expect(devRow).toHaveCount(1, { timeout: 30_000 });
  await expect(devRow.getByRole('checkbox', { name: /^Block internet for / }), 'table: Block internet disabled').toBeDisabled();
  await devRow.locator('td').first().click();
  const drawer = page.getByRole('dialog').first();
  await expect(drawer.getByRole('button', { name: 'Pause Internet' }), 'drawer: Pause Internet disabled').toBeDisabled();
  await expect(drawer.getByRole('button', { name: 'Block Internet' }), 'drawer: Block Internet disabled').toBeDisabled();
  await expect(drawer.getByRole('checkbox', { name: 'Enable parental schedule' }), 'drawer: schedule cannot be turned on').toBeDisabled();
  await expect(drawer.getByRole('checkbox', { name: 'Enable bandwidth limit' }), 'drawer: limit cannot be turned on').toBeDisabled();
  await page.keyboard.press('Escape');

  expect(sh(DUT, "uci show flux | grep -E '=(person|pause)$' || true").trim(), 'no flux person / pause on R2').toBe('');
  expect((trySh(DUT, 'uci show firewall') ?? '').toLowerCase(), 'no firewall rule for the MAC on R2').not.toContain(MAC.toLowerCase());
  expect(nftHasMac(), 'no nft rule for the MAC on R2').toBe(false);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(snap(), 'R2 flux + firewall byte-exact').toEqual(s0);
  cleanupProbe(PEER);
  const res = await held.catch(() => null);
  if (res) expect(res.leaseServer, "the client's lease came from R1").toBe(PEER);
}
