// One sign-in window for access points (SI1), on R1 with R2 as an Adopted AP. R2 gets a temporary root password for
// the "own password" part; it is always removed again. "R2 restarts" = its rpcd restarts: every session on it is gone,
// which is what a restart does to a sign-in.
//   @si1       window, Gateway password, reload, own password, restart of R2, logout
//   @si1-idle  35 minutes without touching the page: still signed in, same session (rpcd ends idle ones after 30)
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { LAB_PW, loginOk } from './lib/join';
import { proofAs } from './lib/proofAs';
import { endSessions } from './lib/refuse';

const main = (page: Page) => page.locator('.main');
const form = (page: Page) => page.locator('form.asi');
const signInButton = (page: Page) => main(page).getByRole('button', { name: /^Sign in to / });
const blank = () => sh(AP, "sed -n 's/^root:\\([^:]*\\):.*/\\1/p' /etc/shadow").trim() === '';
/** Sign-ins to R2 that this page sent (relayed by R1). */
function watchLogins(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (r) => {
    const body = r.method() === 'POST' ? (r.postData() ?? '') : '';
    if (body.includes('flux.ap') && body.includes(AP) && /"login"/.test(body)) sent.push(new Date().toISOString());
  });
  return sent;
}
const rootSessions = () => sh(AP, `ubus call session list | grep -c '"username": "root"'; true`).trim(); // one JSON object per session

test.beforeAll(() => {
  expect(blank(), 'R2 starts without a password').toBe(true);
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
});
test.afterAll(() => {
  if (!blank()) sh(AP, 'passwd -d root >/dev/null 2>&1; true');
  expect(blank(), 'R2 has no password again').toBe(true);
});

async function openWindow(page: Page) {
  await openRoute(page, 'devices');
  await signInButton(page).first().click();
  await expect(form(page)).toBeVisible();
}

test('@mutate @si1 SI1 Sign-in window: nothing sent before Sign in; Gateway password; own password; R2 restart; logout', async ({
  page
}) => {
  test.setTimeout(500_000);
  const sent = watchLogins(page);
  await signIn(page, GW);

  // Same window on every page, opened in place.
  for (const id of ['devices', 'config-health', 'parental-controls', 'mesh-wi-fi', 'channel-scanner', 'beacons']) {
    await page.evaluate((h) => (location.hash = h), id);
    // Also on Channel Scanner, whose Wi-Fi scan holds up every other answer for 15 s.
    await main(page)
      .getByRole('button', { name: /^Sign in( to |$)/ })
      .first()
      .click({ timeout: 10_000 });
    await expect(form(page), id).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(`main[data-page-id="${id}"]`), id).toHaveCount(1);
    await form(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(form(page)).toHaveCount(0);
  }
  await openWindow(page);
  await expect(form(page)).toContainText('Only for a router you set up yourself');
  expect(sent, 'no password sent before Sign in is pressed').toEqual([]);
  await form(page).locator('.asi-go').click();
  await expect(page.locator('.toast').filter({ hasText: 'Signed in to ' }).first()).toBeVisible({ timeout: 30_000 });
  expect(sent.length, 'one sign-in').toBe(1);
  proofAs(
    'SI1',
    'one sign-in window: the Gateway password in one click when the access point has the same',
    'Gateway',
    'Adopted AP'
  );
  await expect(signInButton(page)).toHaveCount(0);

  // A reload keeps it.
  await page.reload();
  await expect(main(page).locator('h1').first()).toBeVisible({ timeout: 30_000 });
  await openRoute(page, 'config-health');
  await openRoute(page, 'devices');
  await page.waitForTimeout(5000);
  await expect(signInButton(page), 'signed in after a reload').toHaveCount(0);

  // R2 gets its own password; a new session in the same browser.
  sh(AP, `printf '${LAB_PW}\\n${LAB_PW}\\n' | passwd root >/dev/null 2>&1`);
  expect(loginOk(AP, LAB_PW) && !loginOk(AP, ''), 'R2 takes only its own password').toBe(true);
  await page.evaluate(() => sessionStorage.clear());
  endSessions(AP);
  await page.reload();
  await signIn(page, GW);
  await openWindow(page);
  await expect(form(page), 'known router: no warning').not.toContainText('Only for a router you set up yourself');
  await form(page).locator('.asi-go').click();
  await expect(form(page).getByRole('alert')).toContainText(/password/i, { timeout: 30_000 });
  expect(rootSessions(), 'no session on R2').toBe('0');
  proofAs('SI1', 'a refused password is named; no session on the access point', 'Gateway', 'Adopted AP');
  await form(page).getByLabel('Password', { exact: true }).fill(LAB_PW);
  await form(page).locator('.asi-go').click();
  await expect(form(page)).toHaveCount(0, { timeout: 30_000 });
  await expect(signInButton(page)).toHaveCount(0);

  // R2 loses every session: Flux signs in again by itself, with R2's own password.
  const before = sent.length;
  expect(Number(rootSessions()), 'signed in on R2').toBeGreaterThan(0);
  sh(AP, '/etc/init.d/rpcd restart');
  await waitFor(() => trySh(AP, 'ubus list session') !== null, 20_000);
  expect(rootSessions(), 'no session left on R2').toBe('0');
  for (const id of ['config-health', 'devices', 'mesh-wi-fi', 'devices']) await openRoute(page, id);
  expect(await waitFor(() => rootSessions() !== '0', 60_000), 'signed in again by itself').toBe(true);
  await page.waitForTimeout(5000);
  await expect(signInButton(page), 'never asked').toHaveCount(0);
  await expect(form(page)).toHaveCount(0);
  proofAs('SI1', 'after its rpcd restarted the page signs in again by itself', 'Gateway', 'Adopted AP');
  console.log(`SI1 sign-ins after the restart: ${sent.length - before}`);

  // Logout forgets it.
  await page
    .getByRole('button', { name: /^(Log out|Logout|Sign out)$/ })
    .first()
    .click();
  await expect(page.locator('input[autocomplete="username"]')).toBeVisible({ timeout: 20_000 });
  expect(await waitFor(() => rootSessions() === '0', 30_000), 'no session is left on R2').toBe(true);
  proofAs('SI1', 'logout ends the sessions on the access point too', 'Gateway', 'Adopted AP');
  await signIn(page, GW);
  await openRoute(page, 'devices');
  await expect(signInButton(page).first(), 'asked again after logout').toBeVisible({ timeout: 30_000 });
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(stored, 'password never stored').not.toContain(LAB_PW);
  proofAs('SI1', 'a password of its own can be typed and is remembered until logout', 'Gateway', 'Adopted AP');
});

test('@mutate @si1-idle SI1-IDLE 35 minutes idle: R2 still signed in with the same session', async ({ page }) => {
  test.setTimeout(45 * 60_000);
  const sent = watchLogins(page);
  await signIn(page, GW);
  await openWindow(page);
  await form(page).locator('.asi-go').click();
  await expect(form(page)).toHaveCount(0, { timeout: 30_000 });
  await openRoute(page, 'about').catch(() => {});
  const n = sent.length;
  for (let m = 5; m <= 35; m += 5) {
    await page.waitForTimeout(5 * 60_000);
    console.log(`SI1-IDLE ${m} min: root sessions on R2 ${rootSessions()}, new sign-ins ${sent.length - n}`);
  }
  expect(sent.length, 'no second sign-in was needed').toBe(n);
  await openRoute(page, 'devices');
  await page.waitForTimeout(8000);
  await expect(signInButton(page)).toHaveCount(0);
  expect(sent.length).toBe(n);
  proofAs('SI1', '35 minutes without use: still signed in', 'Gateway', 'Adopted AP');
});
