// CFG-02 Config Health while the access point refuses the password: it is asked for again. R2 gets a password for the
// test; the router takes it away by itself after ten minutes should this computer be gone. SSH goes by key.
import { expect, test } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { LAB_PW, loginOk } from './lib/join';
import { proof } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, sh, shIn, uciChanges } from './lib/router';
import { armWayBack, callOffWayBack } from './lib/timedRestore';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway row');
const hash = () => sh(AP, 'awk -F: \'$1=="root"{print $2}\' /etc/shadow');
let before: Record<string, string> = {};
test.beforeEach(() => {
  expectColumn();
  expect(hash(), 'R2 starts without a password').toBe('');
  before = configSnapshot(AP);
  armWayBack(AP, ['/etc/shadow'], 600);
});
test.afterEach(() => {
  shIn(AP, 'cat > /tmp/hil.sh; sh /tmp/hil.sh; rm -f /tmp/hil.sh', "sed -i 's/^root:[^:]*:/root::/' /etc/shadow\n");
  expect(callOffWayBack(AP), 'the way back was not needed').toBe(true);
  expect(hash(), 'no password again').toBe('');
  expect(changedConfigs(before, configSnapshot(AP))).toEqual([]);
  expect(uciChanges(AP)).toBe('');
});

test('@mutate @risky @cfgpw CFG-02 A refused password', async ({ page }) => {
  test.setTimeout(300_000);
  shIn(AP, 'passwd root >/dev/null 2>&1', `${LAB_PW}\n${LAB_PW}\n`);
  expect(loginOk(AP, LAB_PW), 'R2 takes the new password').toBeTruthy();
  await signIn(page, GW);
  await openRoute(page, 'config-health');
  const main = page.locator('.main');
  const all = main.getByRole('button', { name: 'Fix All' });
  await expect(all).toBeEnabled({ timeout: 120_000 });
  await all.click();
  const form = page.locator('form.asi').last();
  await expect(form).toBeVisible({ timeout: 30_000 });
  await form.getByRole('button', { name: 'Gateway password', exact: true }).click();
  await form.locator('.asi-go').click(); // the Gateway has none: R2 refuses it
  await expect(
    form
      .getByText(/password/i)
      .filter({ hasText: /invalid|wrong|refused|not accept|incorrect/i })
      .first()
  ).toBeVisible({ timeout: 60_000 });
  await expect(form, 'asked again').toBeVisible();
  await form.getByRole('button', { name: 'Another password', exact: true }).click();
  await form.getByLabel('Username').fill('root');
  await form.getByLabel('Password', { exact: true }).fill(LAB_PW);
  await form.locator('.asi-go').click();
  await expect(page.locator('form.asi')).toHaveCount(0, { timeout: 60_000 });
  await page.keyboard.press('Escape');
  const card = main.locator(`[id="health-router-${AP}"]`);
  await expect(card.getByRole('button', { name: 'Manage' }), 'signed in now').toBeVisible({ timeout: 120_000 });
  await expect(card.locator('h2 .cnt-pill'), 'and checked').toBeVisible();
  proof('CFG-02', 'a refused password is asked for again');
});
