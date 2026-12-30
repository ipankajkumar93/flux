// Devices > Sign in on the Gateway (R1) with an empty password (HW-24): R2 has no root
// password, so it signs in; with a temporary password set on R2 the router itself refuses the empty one.
// The temporary password is removed afterwards (blank login verified).
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet } from './lib/router';
import { signIn, openRoute, toasts, useGatewayPassword } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const blank = () => sh(AP, "sed -n 's/^root:\\([^:]*\\):.*/\\1/p' /etc/shadow").trim() === '';

test.afterAll(() => {
  if (!blank()) {
    console.log('DV4 afterAll: removing the temporary R2 password');
    sh(AP, 'passwd -d root');
  }
  expect(blank(), 'R2 root password empty again').toBe(true);
});

async function unlock(page: Page) {
  await signIn(page, GW);
  await openRoute(page, 'devices');
  await main(page)
    .getByRole('button', { name: /^Sign in to / })
    .first()
    .click();
}

test('@mutate @dv4 DV4 Devices sign-in with an empty password: works with no password, refused with one', async ({
  page
}) => {
  test.setTimeout(240_000);
  expect(blank(), 'R2 starts with no password').toBe(true);
  await unlock(page);
  expect(await useGatewayPassword(page), 'sign-in window shown').toBe(true);
  await expect.poll(() => toasts(page), { timeout: 20_000 }).toContainEqual(expect.stringMatching(/^Signed in to /));
  await expect(main(page).getByRole('button', { name: /^Sign in to / }), 'nothing left to sign in').toHaveCount(0);
  proof('DV4', 'an empty password signs in to an access point without a password', 'Gateway');
  const sessions = () => sh(AP, 'ubus call session list | grep -c \'"username": "root"\'; true');

  sh(AP, "printf 'HilTmp-dv4-9x\\nHilTmp-dv4-9x\\n' | passwd root >/dev/null 2>&1");
  expect(blank(), 'temporary password set').toBe(false);
  await page.context().clearCookies();
  await page.evaluate(() => sessionStorage.clear());
  await unlock(page);
  // Refused: the window stays open and asks for the router's own password.
  const name = uciGet(AP, 'system.@system[0].hostname');
  const open = sessions();
  await page.locator('form.asi .asi-go').click();
  await expect(page.locator('form.asi').getByRole('alert')).toContainText('Invalid username or password', {
    timeout: 30_000
  });
  await expect(page.locator('form.asi').getByLabel('Password', { exact: true })).toBeVisible();
  const login = trySh(AP, `ubus call session login '{"username":"root","password":""}'`);
  expect(login, 'R2 itself refuses the empty password').toBeNull();
  await expect(page.locator('form.asi').getByRole('alert')).toHaveCount(1);
  await expect(page.getByRole('dialog', { name: new RegExp(name) })).toBeVisible();
  expect(sessions(), 'no new session on the access point').toBe(open);
  proof(
    'DV4',
    'an access point with another password: the failure is counted and named, no session is made',
    'Gateway'
  );
  sh(AP, 'passwd -d root >/dev/null 2>&1; true');
  for (const ip of [GW, AP]) expect(sh(ip, "sed -n 's/^root:\\([^:]*\\):.*/\\1/p' /etc/shadow"), ip).toBe('');
  proof('DV4', 'after the test neither router has a password', 'Gateway');
});
