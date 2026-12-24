// Devices > "Sign in to all beacons" on the Gateway (R1) with an empty password (HW-24): R2 has no root
// password, so it signs in; with a temporary password set on R2 the router itself refuses the empty one.
// The temporary password is removed afterwards (blank login verified).
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh } from './lib/router';
import { signIn, openRoute, toasts } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const blank = () => sh(AP, "sed -n 's/^root:\\([^:]*\\):.*/\\1/p' /etc/shadow").trim() === '';

test.afterAll(() => {
  if (!blank()) { console.log('DV4 afterAll: removing the temporary R2 password'); sh(AP, 'passwd -d root'); }
  expect(blank(), 'R2 root password empty again').toBe(true);
});

async function unlock(page: Page) {
  await signIn(page, GW);
  await openRoute(page, 'devices');
  await main(page).getByRole('button', { name: 'Sign in to all beacons' }).click();
  const dlg = page.getByRole('dialog', { name: 'Sign in to all beacons' });
  await dlg.getByLabel('Username').fill('root');
  await dlg.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dlg).toBeHidden({ timeout: 30_000 });
}

test('@mutate @dv4 DV4 Sign in to all beacons with an empty password: works with no password, refused with one', async ({ page }) => {
  test.setTimeout(240_000);
  expect(blank(), 'R2 starts with no password').toBe(true);
  await unlock(page);
  await expect.poll(() => toasts(page), { timeout: 20_000 }).toContainEqual(expect.stringMatching(/^Connected to all 1 beacons\.$/));
  await expect(main(page).getByRole('button', { name: 'Sign in to all beacons' }), 'nothing left to sign in').toHaveCount(0);

  sh(AP, "printf 'HilTmp-dv4-9x\\nHilTmp-dv4-9x\\n' | passwd root >/dev/null 2>&1");
  expect(blank(), 'temporary password set').toBe(false);
  await page.context().clearCookies();
  await page.evaluate(() => sessionStorage.clear());
  await unlock(page);
  await expect.poll(() => toasts(page), { timeout: 20_000 }).toContainEqual(expect.stringMatching(/^Signed in to 0 beacons; 1 failed/));
  const login = trySh(AP, `ubus call session login '{"username":"root","password":""}'`);
  expect(login, 'R2 itself refuses the empty password').toBeNull();
});
