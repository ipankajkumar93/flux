// J: joining with a Join code from the Gateway (the manual path; S1d/M1 cover the automatic "Ready to
// add"). R1 = Gateway, R2 = standalone (Wired AP baseline) at the start of each join row.
// J0 wrong key refused, nothing changes | J1 code + one-time key -> Adopt | J2 -> Monitor | J3 code that
// carries the Gateway password ("Automatically") -> Adopt.
// After J1 run S3-AP (leave, byte-exact restore); after J2 run M3 (Gateway Remove).
import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  GW,
  AP,
  sh,
  uciGet,
  uciChanges,
  waitFor,
  configSnapshot,
  changedConfigs,
  NTP_BEFORE,
  ntpOf
} from './lib/router';
import { signIn, openRoute, pickTab, useGatewayPassword } from './lib/ui';
import { PRE_ADOPT, packages, expectLeftAndRestored } from './lib/leave';
import { uciFlat, diffFlat, printDiff } from './lib/diff';
import {
  LAB_PW,
  clearPasswords,
  gatewayCodes,
  gatewayCodesWithPassword,
  joinOnAp,
  loginOk,
  setGatewayPassword
} from './lib/join';
import { proofAs } from './lib/proofAs';

test.describe.configure({ mode: 'serial' });

test('@mutate @j @j0 J0 Join code with a wrong secret: refused with a reason, R2 unchanged', async ({ page }) => {
  test.setTimeout(240_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  const before = configSnapshot(AP);
  const { code, key } = await gatewayCodes(page);
  // Well-formed but wrong, so the router itself has to refuse it.
  const ap = await joinOnAp(page, code, key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A'));
  await expect(
    ap
      .locator('.toast, .main [role="alert"]')
      .filter({ hasText: /Wrong one-time key/i })
      .first()
  ).toBeVisible({ timeout: 60_000 });
  proofAs('J0', 'a wrong one-time key is refused with the reason', 'Gateway', 'Adopted AP');
  console.log('J0 messages:', (await ap.locator('.toast, .main [role="alert"]').allInnerTexts()).join(' | '));
  await expect(ap.getByRole('dialog')).toHaveCount(0);
  expect(changedConfigs(before, configSnapshot(AP)), 'nothing changed on R2').toEqual([]);
  expect(uciChanges(AP)).toBe('');
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  proofAs('J0', "the router's settings are unchanged and nothing is staged", 'Gateway', 'Adopted AP');
});

test('@mutate @j @j1 J1 Join code + one-time key -> Adopt: R2 becomes an Adopted AP running the Gateway profile', async ({
  page
}) => {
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
  await expect(
    ap
      .locator('.toast')
      .filter({ hasText: /adopt|joined|added/i })
      .first()
  ).toBeVisible({ timeout: 180_000 });
  console.log('J1 toasts:', (await ap.locator('.toast').allInnerTexts()).join(' | '));
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.mode') === 'adopt' && uciChanges(AP) === '', 120_000, 3000)).toBe(
    true
  );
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
  for (const k of ['roam_trigger_snr', 'load_balancing_threshold']) {
    expect(uciGet(AP, `usteer.@usteer[0].${k}`), `steering ${k} from the join code (HW-5)`).toBe(
      uciGet(GW, `usteer.@usteer[0].${k}`)
    );
  }
  proofAs(
    'J1',
    "joined as Adopted AP with the Gateway's names, security, roaming, steering and revision",
    'Gateway',
    'Adopted AP'
  );
  expect(uciChanges(GW)).toBe('');
  // The Gateway lists it as an Adopted AP once it announces itself.
  await openRoute(page, 'beacons');
  await expect(page.locator('.main').locator('tr, .node-card').filter({ hasText: AP }).first()).toContainText(
    'Adopted AP',
    { timeout: 90_000 }
  );
  proofAs('J1', 'the Gateway lists it as Adopted AP', 'Gateway', 'Adopted AP');
  await ap.close();
});

test('@mutate @j @j2 J2 Join code + one-time key -> Monitor: R2 joins as Monitored AP, its own config kept', async ({
  page
}) => {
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
  await expect(
    ap
      .locator('.toast')
      .filter({ hasText: /monitor|added|joined/i })
      .first()
  ).toBeVisible({ timeout: 180_000 });
  console.log('J2 toasts:', (await ap.locator('.toast').allInnerTexts()).join(' | '));
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.mode') === 'monitor', 120_000, 3000)).toBe(true);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('agent');
  const d = diffFlat(before, own(AP));
  printDiff('R2 own config after join-code monitor', d);
  expect(d.removed, 'nothing removed').toEqual([]);
  expect(d.changed, 'nothing overwritten (HW-8)').toEqual([]);
  for (const a of d.added)
    expect(a, 'only a missing Wi-Fi country may be filled').toMatch(/^wireless\.[^.]+\.country=/);
  proofAs('J2', 'joined as Monitored AP with its own settings kept', 'Monitored AP');
  expect(uciChanges(AP)).toBe('');
  await openRoute(page, 'beacons');
  await expect(page.locator('.main').locator('tr, .node-card').filter({ hasText: AP }).first()).toContainText(
    'Monitored AP',
    { timeout: 90_000 }
  );
  proofAs('J2', 'the Gateway lists it as Monitored AP', 'Monitored AP');
  await ap.close();
});

// ---- J3: "Automatically" (code with the password). Needs a Gateway admin password; the lab routers have none, so
// the row sets a temporary one (user-approved 2026-12-22) and ALWAYS removes it again on both routers.
test.afterAll(() => {
  clearPasswords();
  for (const ip of [GW, AP]) expect(loginOk(ip, ''), `${ip}: blank root login works again`).toBe(true);
});

test('@mutate @j @j3 J3 Join code with password ("Automatically") -> Adopt: the AP takes the Gateway password and is managed at once', async ({
  page
}) => {
  test.setTimeout(900_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  const want = packages(readFileSync(PRE_ADOPT, 'utf8'));
  try {
    // 1. Gateway admin password, set in Flux (Administration > Router password).
    await setGatewayPassword(page, LAB_PW);

    // 2. Gateway: Add another router > Automatically > the admin password -> code + one-time key.
    const { code, key } = await gatewayCodesWithPassword(page, LAB_PW);

    // 3. R2 joins with code + key and adopts; the Gateway password is pre-filled for the sync.
    const ap = await joinOnAp(page, code, key);
    const dlg = ap.getByRole('dialog');
    await expect(dlg).toContainText('Choose how this router should join', { timeout: 60_000 });
    await dlg.getByRole('button', { name: 'Adopt', exact: true }).click();
    await dlg.getByRole('button', { name: /^(Add to Mesh|Continue with existing)$/ }).click({ timeout: 30_000 });
    await expect(
      ap
        .locator('.toast')
        .filter({ hasText: /adopt|joined|added/i })
        .first()
    ).toBeVisible({ timeout: 180_000 });
    console.log('J3 toasts:', (await ap.locator('.toast').allInnerTexts()).join(' | '));
    expect(await waitFor(() => uciGet(AP, 'flux.mesh.mode') === 'adopt' && uciChanges(AP) === '', 120_000, 3000)).toBe(
      true
    );
    expect(await waitFor(() => loginOk(AP, LAB_PW), 60_000), 'R2 root password = the Gateway password').toBe(true);
    expect(loginOk(AP, ''), 'blank login refused on R2').toBe(false);
    proofAs('J3', "the access point takes over the Gateway's password", 'Gateway', 'Adopted AP');
    await ap.close();

    // 4. The Gateway manages R2 with its own password, nothing typed: Manage -> "Use my Gateway
    // password" (one click; S-10 keeps a beacon untrusted until a sign-in works, HW-12).
    await openRoute(page, 'beacons');
    const row = page.locator('.main tr').filter({ hasText: AP });
    await expect(row).toContainText('Adopted AP', { timeout: 90_000 });
    await row.getByRole('button', { name: 'Manage' }).click();
    expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
    await expect(page.locator('.main')).not.toContainText(/Sign in failed|password differs/i, { timeout: 30_000 });
    await expect(pickTab(page, 'Overview')).toBeVisible({ timeout: 30_000 });
    proofAs('J3', 'the Gateway manages it with one click, nothing typed', 'Gateway', 'Adopted AP');

    // 5. Leave from R2 (its new password) with the pre-Adopt reset: byte-exact back.
    const ap2 = await page.context().newPage();
    await signIn(ap2, AP, '', LAB_PW);
    await openRoute(ap2, 'mesh-wi-fi');
    await ap2.locator('.main').getByRole('button', { name: 'Leave Mesh' }).click();
    const leave = ap2.getByRole('dialog', { name: 'Leave the network?' });
    await leave.getByRole('checkbox', { name: /pre-Adopt backup/ }).check({ force: true });
    await leave.getByRole('button', { name: 'Leave network' }).click();
    await expectLeftAndRestored(want);
    proofAs('J3', 'leaving brings its settings back byte-exact', 'Gateway', 'Adopted AP');
    await ap2.close();
  } finally {
    clearPasswords();
  }
  for (const ip of [GW, AP]) expect(loginOk(ip, ''), `${ip}: password removed, blank login works`).toBe(true);
  proofAs('J3', 'afterwards neither router has a password', 'Gateway', 'Adopted AP');
});
