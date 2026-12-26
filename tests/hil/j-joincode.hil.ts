// J: joining with a Join code from the Gateway (the manual path; S1d/M1 cover the automatic "Ready to
// add"). R1 = Gateway, R2 = standalone (Wired AP baseline) at the start of each join row.
// J0 wrong key refused, nothing changes | J1 code + one-time key -> Adopt | J2 -> Monitor | J3 code that
// carries the Gateway password ("Automatically") -> Adopt.
// After J1 run S3-AP (leave, byte-exact restore); after J2 run M3 (Gateway Remove).
import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { GW, AP, sh, trySh, uciGet, uciChanges, waitFor, configSnapshot, changedConfigs, NTP_BEFORE, ntpOf } from './lib/router';
import { signIn, openRoute, clickIfShown, pickTab } from './lib/ui';
import { PRE_ADOPT, packages, expectLeftAndRestored } from './lib/leave';
import { uciFlat, diffFlat, printDiff } from './lib/diff';

test.describe.configure({ mode: 'serial' });

interface Codes { code: string; key: string }
const KEY_RE = /^[A-Z2-9]{4}(-[A-Z2-9]{4}){4}$/;

/** The Gateway's Beacons > Add another router, "Without the password": the Join code and its one-time key. */
async function gatewayCodes(page: Page): Promise<Codes> {
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  const main = page.locator('.main');
  await main.getByRole('button', { name: 'Add', exact: true }).first().click();
  await main.getByRole('radio', { name: /^Without the password/ }).check();
  const codeBox = main.getByRole('textbox', { name: /^Join code/ });
  await expect(codeBox, 'join code shown').toHaveValue(/^FM5\./, { timeout: 30_000 });
  const code = await codeBox.inputValue();
  const key = await main.locator('#beacon-join-key').inputValue();
  expect(key, 'one-time key shown').toMatch(KEY_RE);
  return { code, key };
}

/** R2 Beacons > Join an existing mesh: paste code + secret, press Join. Returns R2's page. */
async function joinOnAp(page: Page, code: string, secret: string): Promise<Page> {
  const ap = await page.context().newPage();
  await signIn(ap, AP);
  await openRoute(ap, 'beacons');
  const main = ap.locator('.main');
  await main.getByRole('textbox', { name: /^Join code/ }).fill(code);
  await main.getByRole('textbox', { name: /^One-time key/ }).fill(secret);
  await main.getByRole('button', { name: 'Join', exact: true }).click();
  return ap;
}

test('@mutate @j J0 Join code with a wrong secret: refused with a reason, R2 unchanged', async ({ page }) => {
  test.setTimeout(240_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  const before = configSnapshot(AP);
  const { code, key } = await gatewayCodes(page);
  // Well-formed but wrong, so the router itself has to refuse it.
  const ap = await joinOnAp(page, code, key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A'));
  await expect(ap.locator('.toast, .main [role="alert"]').filter({ hasText: /Wrong one-time key/i }).first()).toBeVisible({ timeout: 60_000 });
  console.log('J0 messages:', (await ap.locator('.toast, .main [role="alert"]').allInnerTexts()).join(' | '));
  await expect(ap.getByRole('dialog')).toHaveCount(0);
  expect(changedConfigs(before, configSnapshot(AP)), 'nothing changed on R2').toEqual([]);
  expect(uciChanges(AP)).toBe('');
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
});

test('@mutate @j J1 Join code + one-time key -> Adopt: R2 becomes an Adopted AP running the Gateway profile', async ({ page }) => {
  test.setTimeout(480_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  const gw0 = uciFlat(GW);
  const ap0 = uciFlat(AP);
  const { code, key } = await gatewayCodes(page);
  const ap = await joinOnAp(page, code, key);
  const dlg = ap.getByRole('dialog');
  await expect(dlg).toContainText('Choose how this router should join', { timeout: 60_000 });
  await dlg.getByRole('button', { name: 'Adopt', exact: true }).click();
  await expect(dlg).toContainText('Pre-Adopt', { timeout: 30_000 });
  await dlg.getByRole('button', { name: /^(Add to Mesh|Continue with existing)$/ }).click();
  await expect(ap.locator('.toast').filter({ hasText: /adopt|joined|added/i }).first()).toBeVisible({ timeout: 180_000 });
  console.log('J1 toasts:', (await ap.locator('.toast').allInnerTexts()).join(' | '));
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.mode') === 'adopt' && uciChanges(AP) === '', 120_000, 3000)).toBe(true);
  await page.waitForTimeout(25_000);
  printDiff('R2 after join-code adopt', diffFlat(ap0, uciFlat(AP)));
  printDiff('R1 after join-code adopt', diffFlat(gw0, uciFlat(GW)));
  expect(uciGet(AP, 'flux.mesh.role')).toBe('agent');
  expect(uciGet(AP, 'flux.mesh.gateway_ip')).toBe(GW);
  expect(uciGet(AP, 'flux.mesh.profile_rev'), 'R2 holds the Gateway profile revision').toBe(
    String(JSON.parse(sh(GW, 'ubus call flux.mesh status')).profile_rev)
  );
  const ssids = (ip: string) => sh(ip, `iw dev | sed -n 's/^\\s*ssid //p' | grep -v "^Restricted AirSpace$" | sort`);
  expect(ssids(AP), 'R2 broadcasts the Gateway SSIDs').toBe(ssids(GW));
  for (const phy of ['phy0', 'phy1']) {
    const q = `grep -E "^(ssid2?|wpa_key_mgmt|mobility_domain|ieee80211w)=" /var/run/hostapd-${phy}.conf || true`;
    expect(sh(AP, q), `${phy} hostapd security matches`).toBe(sh(GW, q));
  }
  for (const k of ['min_snr', 'load_balancing_threshold']) {
    expect(uciGet(AP, `usteer.@usteer[0].${k}`), `steering ${k} from the join code (HW-5)`).toBe(uciGet(GW, `usteer.@usteer[0].${k}`));
  }
  expect(uciChanges(GW)).toBe('');
  // The Gateway lists it as an Adopted AP once it announces itself.
  await openRoute(page, 'beacons');
  await expect(page.locator('.main').locator('tr, .node-card').filter({ hasText: AP }).first()).toContainText('Adopted AP', { timeout: 90_000 });
  await ap.close();
});

test('@mutate @j J2 Join code + one-time key -> Monitor: R2 joins as Monitored AP, its own config kept', async ({ page }) => {
  test.setTimeout(480_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  const own = (ip: string) => uciFlat(ip, ['network', 'dhcp', 'firewall', 'wireless']);
  const before = own(AP);
  writeFileSync(NTP_BEFORE, JSON.stringify(ntpOf(AP))); // M3 requires it back (HW-11)
  const { code, key } = await gatewayCodes(page);
  const ap = await joinOnAp(page, code, key);
  const dlg = ap.getByRole('dialog');
  await expect(dlg).toContainText('Choose how this router should join', { timeout: 60_000 });
  // Leave "Sync router login password" off: the lab routers keep their own (empty) root password.
  const pw = dlg.getByRole('checkbox', { name: /Sync router login password/ });
  if (await pw.isChecked().catch(() => false)) await pw.uncheck();
  await dlg.getByRole('button', { name: 'Monitor', exact: true }).click();
  await expect(ap.locator('.toast').filter({ hasText: /monitor|added|joined/i }).first()).toBeVisible({ timeout: 180_000 });
  console.log('J2 toasts:', (await ap.locator('.toast').allInnerTexts()).join(' | '));
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.mode') === 'monitor', 120_000, 3000)).toBe(true);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('agent');
  const d = diffFlat(before, own(AP));
  printDiff('R2 own config after join-code monitor', d);
  expect(d.removed, 'nothing removed').toEqual([]);
  expect(d.changed, 'nothing overwritten (HW-8)').toEqual([]);
  for (const a of d.added) expect(a, 'only a missing Wi-Fi country may be filled').toMatch(/^wireless\.[^.]+\.country=/);
  expect(uciChanges(AP)).toBe('');
  await openRoute(page, 'beacons');
  await expect(page.locator('.main').locator('tr, .node-card').filter({ hasText: AP }).first()).toContainText('Monitored AP', { timeout: 90_000 });
  await ap.close();
});

// ---- J3: "Automatically" (code with the password). Needs a Gateway admin password; the lab routers have none, so
// the row sets a temporary one (user-approved 2026-12-22) and ALWAYS removes it again on both routers.
const LAB_PW = 'HilLab-7q2Wm9xZ!';
const loginOk = (ip: string, pw: string) =>
  trySh(ip, `ubus call session login '${JSON.stringify({ username: 'root', password: pw })}' >/dev/null && echo ok`) === 'ok';
function clearPasswords() {
  for (const ip of [GW, AP]) trySh(ip, 'passwd -d root >/dev/null 2>&1; true');
}
test.afterAll(() => {
  clearPasswords();
  for (const ip of [GW, AP]) expect(loginOk(ip, ''), `${ip}: blank root login works again`).toBe(true);
});

test('@mutate @j J3 Join code with password ("Automatically") -> Adopt: the AP takes the Gateway password and is managed at once', async ({ page }) => {
  test.setTimeout(900_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  const want = packages(readFileSync(PRE_ADOPT, 'utf8'));
  try {
    // 1. Gateway admin password, set in Flux (Administration > Router password).
    await signIn(page, GW);
    await openRoute(page, 'admin');
    const main = page.locator('.main');
    await main.getByRole('textbox', { name: 'New password' }).fill(LAB_PW);
    await main.getByRole('textbox', { name: 'Confirm', exact: true }).fill(LAB_PW);
    await main.getByRole('button', { name: 'Change password' }).click();
    await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Change|Continue|Confirm/ }).last(), 5000);
    expect(await waitFor(() => loginOk(GW, LAB_PW), 30_000), 'R1 root password set').toBe(true);
    expect(loginOk(GW, ''), 'blank login refused on R1').toBe(false);

    // 2. Gateway: Add another router > Automatically > the admin password -> code + one-time key.
    await signIn(page, GW, '', LAB_PW);
    await openRoute(page, 'beacons');
    await main.getByRole('button', { name: 'Add', exact: true }).first().click();
    await main.getByRole('radio', { name: /^Automatically/ }).check();
    await main.getByRole('textbox', { name: 'Admin password' }).fill(LAB_PW);
    await main.getByRole('button', { name: 'Use password' }).click();
    const codeBox = main.getByRole('textbox', { name: /^Join code/ });
    await expect(codeBox).toHaveValue(/^FM5P\./, { timeout: 30_000 });
    const code = await codeBox.inputValue();
    const key = await main.locator('#beacon-join-key').inputValue();
    expect(key, 'one-time key shown').toMatch(KEY_RE);
    expect(code, 'the code never carries the password in clear').not.toContain(LAB_PW);

    // 3. R2 joins with code + key and adopts; the Gateway password is pre-filled for the sync.
    const ap = await joinOnAp(page, code, key);
    const dlg = ap.getByRole('dialog');
    await expect(dlg).toContainText('Choose how this router should join', { timeout: 60_000 });
    await dlg.getByRole('button', { name: 'Adopt', exact: true }).click();
    await dlg.getByRole('button', { name: /^(Add to Mesh|Continue with existing)$/ }).click({ timeout: 30_000 });
    await expect(ap.locator('.toast').filter({ hasText: /adopt|joined|added/i }).first()).toBeVisible({ timeout: 180_000 });
    console.log('J3 toasts:', (await ap.locator('.toast').allInnerTexts()).join(' | '));
    expect(await waitFor(() => uciGet(AP, 'flux.mesh.mode') === 'adopt' && uciChanges(AP) === '', 120_000, 3000)).toBe(true);
    expect(await waitFor(() => loginOk(AP, LAB_PW), 60_000), 'R2 root password = the Gateway password').toBe(true);
    expect(loginOk(AP, ''), 'blank login refused on R2').toBe(false);
    await ap.close();

    // 4. The Gateway manages R2 with its own password, nothing typed: Manage -> "Use my Gateway
    // password" (one click; S-10 keeps a beacon untrusted until a sign-in works, HW-12).
    await openRoute(page, 'beacons');
    const row = page.locator('.main tr').filter({ hasText: AP });
    await expect(row).toContainText('Adopted AP', { timeout: 90_000 });
    await row.getByRole('button', { name: 'Manage' }).click();
    await page.getByRole('button', { name: 'Use my Gateway password' }).click({ timeout: 30_000 });
    await clickIfShown(page.locator('.main').getByRole('button', { name: 'Connect', exact: true }), 5000);
    await expect(page.locator('.main')).not.toContainText(/Sign in failed|password differs/i, { timeout: 30_000 });
    await expect(pickTab(page, 'Overview')).toBeVisible({ timeout: 30_000 });

    // 5. Leave from R2 (its new password) with the pre-Adopt reset: byte-exact back.
    const ap2 = await page.context().newPage();
    await signIn(ap2, AP, '', LAB_PW);
    await openRoute(ap2, 'mesh');
    await ap2.locator('.main').getByRole('button', { name: 'Leave Mesh' }).click();
    const leave = ap2.getByRole('dialog', { name: 'Leave the network?' });
    await leave.getByRole('checkbox', { name: /pre-Adopt backup/ }).check({ force: true });
    await leave.getByRole('button', { name: 'Leave network' }).click();
    await expectLeftAndRestored(want);
    await ap2.close();
  } finally {
    clearPasswords();
  }
  for (const ip of [GW, AP]) expect(loginOk(ip, ''), `${ip}: password removed, blank login works`).toBe(true);
});
