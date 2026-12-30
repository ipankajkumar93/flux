// HW-85: a router without a root password (demo: ?nopw) is named at the top of Overview, in the bell and in Config
// Health. Overview and the bell cannot be closed: they end when a password is set.
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

const said = 'No router password is set';
const banner = (page: Page) => page.locator('.main .notice').filter({ hasText: said });
const bell = (page: Page) => page.getByRole('button', { name: /^Notifications/ });
const row = (page: Page) =>
  page.getByRole('dialog', { name: 'Notifications' }).locator('.notif-row').filter({ hasText: said });
const count = async (page: Page) =>
  Number(/\((\d+)\)/.exec((await bell(page).getAttribute('aria-label')) ?? '')?.[1] ?? 0);

/** The card is on the screen and has the focus, also on a phone where it is far down the page. */
async function atCard(page: Page) {
  const card = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Router password' }) });
  await expect(card).toBeFocused({ timeout: 15_000 });
  await expect(card.getByRole('heading', { name: 'Router password' })).toBeInViewport();
  await expect(card.locator('input[type="password"]').first()).toBeInViewport();
}

async function shot(page: Page, name: string) {
  if (!process.env.SHOT_DIR) return;
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await page.waitForTimeout(800); // the colours fade over
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${test.info().project.name}-${theme}.png` });
  }
}

test('no router password: first on Overview and in the bell, both gone as soon as one is set', async ({ page }) => {
  await signIn(page, '?nopw=1#overview');
  await expect(banner(page)).toBeVisible({ timeout: 30_000 });
  const [top, head] = [await banner(page).boundingBox(), await page.locator('.main h1').first().boundingBox()];
  expect(top!.y, 'above everything on the page').toBeLessThan(head!.y);
  await expect(banner(page).getByRole('button'), 'only Set password, nothing to close it').toHaveCount(1);
  expect(await cardOverflow(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await bell(page).click();
  await expect(row(page)).toBeVisible();
  await shot(page, 'bell');
  await page.keyboard.press('Escape');
  await expect(row(page)).toHaveCount(0);
  await shot(page, 'overview');
  await bell(page).click();
  await expect(row(page), 'still there').toBeVisible();
  await page.keyboard.press('Escape');
  await banner(page).getByRole('button', { name: 'Set password' }).click();
  await atCard(page);
  await shot(page, 'card');
  await page.evaluate(() => scrollTo(0, 0));
  await bell(page).click();
  await row(page).click();
  await atCard(page);
  await expect(banner(page), 'Overview only').toHaveCount(0);
  await expect.poll(() => count(page)).toBeGreaterThan(0);
  const card = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Router password' }) });
  for (const f of await card.locator('input[type="password"]').all()) await f.fill('New-Pass-5678');
  await card.getByRole('button', { name: 'Change password' }).click();
  const ok = page.getByRole('dialog').getByRole('button', { name: /Change|Continue|Save/ });
  if (
    await ok.waitFor({ state: 'visible', timeout: 2000 }).then(
      () => true,
      () => false
    )
  )
    await ok.click();
  await expect(page.locator('.toast').first()).toBeVisible();
  await bell(page).click();
  await expect(page.getByRole('dialog', { name: 'Notifications' })).toBeVisible();
  await expect(row(page), 'gone from the bell').toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => (location.hash = 'overview'));
  await expect(page.locator('.main h1').first()).toBeVisible();
  await expect(banner(page), 'gone from Overview').toHaveCount(0);
});

test('Config Health names it with Set password', async ({ page }) => {
  await signIn(page, '?nopw=1#config-health');
  await expect(page.locator('.main').getByText(said, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await page.locator('.main').getByRole('button', { name: 'Set password' }).first().click();
  await atCard(page);
});

test('a router with a password shows none of it', async ({ page }) => {
  await signIn(page, '#overview');
  await page.waitForTimeout(4000);
  await expect(banner(page)).toHaveCount(0);
  await bell(page).click();
  await expect(row(page)).toHaveCount(0);
});
