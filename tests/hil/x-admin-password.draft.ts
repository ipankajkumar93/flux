// The root password on the page: ADM-01 refused and long passwords | ADM-02 a new one on the Gateway while an access
// point is adopted | A-PW the same page on an access point. Both routers have no password in the lab; it is taken away
// again after every test, and by the router itself after 15 minutes should this computer be gone. SSH goes by key.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, expectColumn, rowId } from './lib/dut';
import { clearPasswords, loginOk } from './lib/join';
import { proof } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, sh, uciChanges, waitFor } from './lib/router';
import { armWayBack, callOffWayBack } from './lib/timedRestore';
import { openRoute, signIn } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const NEW = 'FluxHil-Adm#2026b';
const LONG = `Hil#${'a7Q'.repeat(20)}`;
const shadow = (ip: string) => sh(ip, 'awk -F: \'$1=="root"{print $2}\' /etc/shadow');
let before: Record<string, Record<string, string>> = {};

test.beforeAll(expectColumn);
test.beforeEach(() => {
  for (const ip of [GW, AP]) expect(shadow(ip), `${ip} starts without a password`).toBe('');
  before = { [GW]: configSnapshot(GW), [AP]: configSnapshot(AP) };
  armWayBack(DUT, ['/etc/shadow'], 900);
});
test.afterEach(() => {
  clearPasswords();
  expect(callOffWayBack(DUT), 'the way back was not needed').toBe(true);
  for (const ip of [GW, AP]) {
    expect(shadow(ip), `${ip} without a password again`).toBe('');
    expect(changedConfigs(before[ip]!, configSnapshot(ip)), ip).toEqual([]);
  }
});

const pw1 = (page: Page) => main(page).getByLabel('New password', { exact: true });
const pw2 = (page: Page) => main(page).getByLabel('Confirm', { exact: true });
const change = (page: Page) => main(page).getByRole('button', { name: 'Change password' });
async function openAdmin(page: Page): Promise<void> {
  await openRoute(page, 'administration');
  await expect(pw1(page)).toBeVisible({ timeout: 60_000 });
}
async function setPassword(page: Page, pw: string): Promise<void> {
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await pw1(page).fill(pw);
  await pw2(page).fill(pw);
  await change(page).click();
  await expect(page.locator('.toast').filter({ hasText: 'password changed' }).first()).toBeVisible({ timeout: 60_000 });
}
/** Does the page let somebody in who opens it in a new browser? */
async function getsIn(browser: Browser, ip: string, pw: string): Promise<boolean> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    return await signIn(await ctx.newPage(), ip, '', pw).then(
      () => true,
      () => false
    );
  } finally {
    await ctx.close();
  }
}
/** The page still works without a new sign-in: it reads the router again. */
async function stillIn(page: Page): Promise<void> {
  await openRoute(page, 'administration');
  await expect(main(page).getByRole('button', { name: 'Save NTP' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('input[autocomplete="username"]')).toHaveCount(0);
}

test('@mutate @risky @admpw ADM-01 Two entries that differ, a weak one, 64 characters', async ({ page, browser }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(600_000);
  await signIn(page, GW);
  await openAdmin(page);
  await expect(change(page)).toBeDisabled();
  await pw1(page).fill(NEW);
  await expect(change(page)).toBeDisabled();
  await pw2(page).fill(`${NEW}x`);
  await expect(change(page)).toBeDisabled();
  await pw2(page).fill(NEW);
  await expect(change(page), 'two equal ones unlock it').toBeEnabled();
  await pw2(page).fill(NEW.toLowerCase());
  await expect(change(page)).toBeDisabled();
  proof('ADM-01', 'two different entries: the button stays locked');
  const panel = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Router password' }) });
  const calm = await panel.innerText();
  for (const weak of ['short1', 'password', 'aaaaaaaaaaaaaaaa']) {
    await pw1(page).fill(weak);
    await pw2(page).fill(weak);
    await expect(change(page), weak).toBeDisabled();
    const said = (await panel.innerText()).replace(calm, '');
    expect(said, `what the page says about ${weak}`).toMatch(
      /at least|too short|weak|common|repeat|guess|minimum|characters/i
    );
  }
  proof('ADM-01', 'a weak password: the button stays locked and says why');
  expect(shadow(GW)).toBe('');
  expect(uciChanges(GW)).toBe('');
  proof('ADM-01', 'the stored password is unchanged');
  await stillIn(page);
  await page.reload();
  await stillIn(page);
  proof('ADM-01', 'a refused change keeps the session');
  expect(LONG).toHaveLength(64);
  await openAdmin(page);
  await setPassword(page, LONG);
  expect([loginOk(GW, LONG), loginOk(GW, LONG.slice(0, 63)), loginOk(GW, '')], 'only the whole one').toEqual([
    true,
    false,
    false
  ]);
  expect(await getsIn(browser, GW, LONG), 'the page takes it').toBe(true);
  proof('ADM-01', '64 characters are accepted and sign in');
});

test('@mutate @risky @admpw ADM-02 A new password on the Gateway with an adopted access point', async ({
  page,
  browser
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(600_000);
  expect(sh(AP, 'uci -q get flux.mesh.mode'), 'R2 is an Adopted AP').toBe('adopt');
  await signIn(page, GW);
  await openAdmin(page);
  await setPassword(page, NEW);
  const offered = page
    .locator('.toast, .main .notice, [role=dialog]')
    .filter({ hasText: /access point/i })
    .filter({ hasText: /password/i })
    .first();
  const offer = await offered.isVisible().catch(() => false);
  expect(shadow(GW)).not.toBe('');
  expect(shadow(AP), 'the access point has none, as before').toBe('');
  proof('ADM-02', 'the password of the access point stays as it was');
  await stillIn(page);
  await openRoute(page, 'beacons');
  await expect(main(page).locator('tr').filter({ hasText: AP })).toContainText(/Adopted AP/, { timeout: 90_000 });
  await page.reload();
  await stillIn(page);
  proof('ADM-02', 'the session of the page goes on after the change');
  expect([loginOk(GW, NEW), loginOk(GW, '')]).toEqual([true, false]);
  expect(await getsIn(browser, GW, NEW)).toBe(true);
  proof('ADM-02', 'a new sign-in needs the new password');
  expect(offer, 'the page offers to set it on the access point too').toBe(true);
  proof('ADM-02', 'Flux offers to set it there too');
});

test(`@mutate @risky @admpw ${rowId('A-PW')} The page changes the password of the access point`, async ({
  page,
  browser
}) => {
  test.skip(!ON_AP, 'Rows of the access point; the Gateway has ADM-01 and ADM-02');
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await openAdmin(page);
  await setPassword(page, NEW);
  expect(loginOk(DUT, NEW)).toBe(true);
  expect(await getsIn(browser, DUT, NEW), 'a new browser signs in').toBe(true);
  proof(rowId('A-PW'), 'the new password signs in');
  expect(loginOk(DUT, '')).toBe(false);
  proof(rowId('A-PW'), 'an empty one is refused');
  await stillIn(page);
  proof(rowId('A-PW'), 'the page stays signed in');
  if (sh(DUT, 'uci -q get flux.mesh.mode') === 'adopt') {
    // The Gateway knows only its own password, which is none.
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const gw = await ctx.newPage();
    await signIn(gw, PEER);
    await openRoute(gw, 'beacons');
    const row = main(gw).locator('tr').filter({ hasText: DUT });
    await expect(row).toContainText(/Adopted AP/, { timeout: 90_000 });
    await row.getByRole('button', { name: 'Manage' }).click();
    const ask = gw.locator('form.asi');
    await expect(ask, 'the Gateway asks').toBeVisible({ timeout: 60_000 });
    await ask.locator('.asi-seg button').nth(1).click();
    await ask.locator('input[type="password"]').first().fill(NEW);
    await ask.locator('button[type="submit"]').click();
    await expect(ask, 'and takes the new one').toHaveCount(0, { timeout: 60_000 });
    await ctx.close();
    proof('A-PW-ADP', 'the Gateway asks for the new password of the access point');
  }
  clearPasswords();
  expect(shadow(DUT)).toBe('');
  expect(loginOk(DUT, ''), 'as at the start').toBe(true);
  expect(changedConfigs(before[DUT]!, configSnapshot(DUT))).toEqual([]);
  expect(await waitFor(() => uciChanges(DUT) === '', 10_000)).toBe(true);
  proof(rowId('A-PW'), 'removed: as before');
});
