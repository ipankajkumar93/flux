// U-WIZ-WIFION: the Setup Wizard's Wi-Fi step on a router whose Wi-Fi is off.
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn, watchErrors } from './helpers';

const wifiTab = (page: Page) => page.getByRole('tab', { name: '3. Wi-Fi' });
const toggle = (page: Page) => page.getByRole('checkbox', { name: 'Turn on Wi-Fi' });
const next = (page: Page) => page.getByRole('button', { name: /Next: Review/ });

test('fresh router: the switch is on, country and password are asked for, Wi-Fi comes on', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, '?wifi=factory#setup-wizard');
  await wifiTab(page).click();
  await expect(toggle(page)).toBeChecked();
  await expect(next(page)).toBeDisabled();
  await expect(page.locator('.panel')).toContainText('Choose your country to turn on Wi-Fi');
  await page.getByLabel('Country / region').selectOption('IN');
  await expect(next(page)).toBeDisabled();
  await page.locator('input[type=password]').first().fill('Str0ng-passw0rd!');
  await expect(next(page)).toBeEnabled();
  expect(await cardOverflow(page)).toEqual([]);
  await next(page).click();
  await expect(page.locator('.wiz-sum')).toContainText('Will be turned on');
  await page.getByRole('button', { name: 'Save & Apply' }).click();
  await page.getByRole('button', { name: /^Keep/ }).first().click();
  await expect(page.getByText('Router setup complete!')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Summary cannot be used to skip the missing country', async ({ page }) => {
  await signIn(page, '?wifi=factory#setup-wizard');
  await page.getByRole('tab', { name: '4. Summary' }).click();
  await page.getByRole('button', { name: 'Save & Apply' }).click();
  await expect(page.getByLabel('Country / region')).toBeVisible();
});

test('Wi-Fi that was set up and turned off: the switch is off and nothing is asked', async ({ page }) => {
  await signIn(page, '?wifi=off#setup-wizard');
  await wifiTab(page).click();
  await expect(toggle(page)).not.toBeChecked();
  await expect(page.locator('.panel')).toContainText('The wizard leaves it off');
  await expect(next(page)).toBeEnabled();
  await page.locator('label.toggle').click();
  await expect(page.locator('.notice')).toContainText(
    'All bands will share the name below. Devices using Home-2.4G, Home-5G, Home-6G may need to reconnect.'
  );
});

test('Wi-Fi already on: no switch', async ({ page }) => {
  await signIn(page, '#setup-wizard');
  await wifiTab(page).click();
  await expect(next(page)).toBeVisible();
  await expect(toggle(page)).toHaveCount(0);
});

test('band buttons and checkboxes: one line each on a desktop', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 1400, 'they wrap where the page is narrower than the card');
  await signIn(page, '#setup-wizard');
  await wifiTab(page).click();
  const row = page.locator('.form-row').filter({ hasText: 'Wi-Fi bands' });
  for (const [what, n] of [
    ['button', 4],
    ['input[type=checkbox]', 3]
  ] as const) {
    await expect(row.locator(what)).toHaveCount(n);
    const tops = await row
      .locator(what)
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    expect(new Set(tops).size, what).toBe(1);
  }
  await expect(row.locator('button').first()).toHaveText('Unified Wi-Fi');
});

test('Summary: one section per step, Edit goes back to it, the PPPoE password is not shown', async ({ page }) => {
  await signIn(page, '#setup-wizard');
  const main = page.locator('.main');
  await main.getByLabel('New admin password').fill('Str0ng-Admin#2026');
  await main.getByLabel('Confirm password').fill('Str0ng-Admin#2026');
  await page.getByRole('tab', { name: '2. Internet' }).click();
  await main.locator('select').first().selectOption('pppoe');
  await main.getByLabel('PPPoE Username').fill('user@isp.example');
  await main.getByLabel('PPPoE Password').fill('ppp-secret-1');
  await page.getByRole('tab', { name: '4. Summary' }).click();
  const sum = page.locator('.wiz-sum');
  await expect(sum.getByRole('heading')).toHaveText(['Router', 'Internet', 'Wi-Fi']);
  await expect(sum).toContainText('PPPoE (ISP login)');
  await expect(sum).toContainText('user@isp.example');
  await expect(sum).toContainText('Will be changed');
  await expect(sum).not.toContainText('ppp-secret-1');
  await expect(sum).not.toContainText('Str0ng-Admin');
  const past = await sum.evaluate((el) => {
    const right = el.getBoundingClientRect().right;
    return [...el.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > right + 1).length;
  });
  expect(past, 'nothing sticks out of the card').toBe(0);
  await sum.getByRole('button', { name: 'Edit Internet' }).click();
  await expect(main.getByLabel('PPPoE Username')).toHaveValue('user@isp.example');
});

test('saving: the unsaved-changes bar stays away, also when the save fails', async ({ page }) => {
  await signIn(page, '#setup-wizard');
  await page.evaluate(() => {
    const w = window as unknown as { __fluxMockFault?: unknown; barSeen?: boolean };
    // Slow apply that then fails: without the hold, the bar appears one second after staging.
    w.__fluxMockFault = { match: 'uci\\.apply', code: 4, delayMs: 3000 };
    w.barSeen = false;
    new MutationObserver(() => {
      if (document.querySelector('.unsaved-bar')) w.barSeen = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole('tab', { name: '4. Summary' }).click();
  await page.getByRole('button', { name: 'Save & Apply' }).click();
  await page.waitForTimeout(2500);
  expect(await page.evaluate(() => (window as unknown as { barSeen?: boolean }).barSeen)).toBe(false);
  await expect(page.getByText(/Could not finish setup/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Save & Apply' })).toBeEnabled();
});
