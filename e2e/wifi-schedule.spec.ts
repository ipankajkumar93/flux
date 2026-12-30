// Wi-Fi Schedule: several per network (HW-98), they follow a renamed network (HW-99), one without a network says so.
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

const main = (page: Page) => page.locator('.main');
const rows = (page: Page) => main(page).locator('.ws-row');
const goTo = async (page: Page, hash: string) => {
  await page.evaluate((h) => (location.hash = h), hash);
  await expect(main(page).locator('h1').first()).toBeVisible();
};

test('a second schedule keeps the first; both follow a renamed network', async ({ page }) => {
  await signIn(page, '#wi-fi-schedule');
  await expect(rows(page).filter({ hasText: 'Home-2.4G' })).toHaveCount(1);
  await main(page).getByRole('button', { name: 'Add schedule' }).click();
  const picker = main(page).locator('details summary').first();
  if ((await picker.innerText()).trim() !== 'Home-2.4G') {
    await picker.click();
    for (const cb of await main(page).locator('.ws-multi-opt input').all()) await cb.uncheck({ force: true });
    await main(page).getByRole('checkbox', { name: 'Home-2.4G', exact: true }).check({ force: true });
  }
  await main(page).getByLabel('Off at').fill('13:00');
  await main(page).getByLabel('Back on at').fill('14:00');
  await main(page).getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save schedule' }).click();
  await expect(rows(page).filter({ hasText: 'Home-2.4G' })).toHaveCount(2);

  await goTo(page, 'main-wi-fi');
  await main(page)
    .getByRole('tab', { name: '2.4 GHz', exact: true })
    .or(main(page).getByRole('button', { name: '2.4 GHz', exact: true }))
    .first()
    .click();
  await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).fill('Home-new');
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  const risk = page.getByRole('button', { name: 'Apply with rollback timer' });
  const keep = page.getByRole('button', { name: /^Keep changes/ });
  await expect(risk.or(keep).first()).toBeVisible({ timeout: 30_000 });
  if (await risk.isVisible()) await risk.click();
  await keep.click({ timeout: 60_000 });
  await expect(keep).toBeHidden({ timeout: 30_000 });
  await page.waitForTimeout(3000); // the access points are updated first
  await goTo(page, 'wi-fi-schedule');
  await expect(rows(page).filter({ hasText: 'Home-new' })).toHaveCount(2);
  await expect(rows(page).filter({ hasText: 'No network' })).toHaveCount(0);
});

test('a schedule whose network is gone says that it does nothing', async ({ page }, info) => {
  await signIn(page, '#main-wi-fi');
  await main(page)
    .getByRole('tab', { name: '2.4 GHz', exact: true })
    .or(main(page).getByRole('button', { name: '2.4 GHz', exact: true }))
    .first()
    .click();
  await main(page).getByRole('button', { name: 'Delete SSID' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Delete/ })
    .click();
  await page.getByRole('button', { name: /^Keep changes/ }).click({ timeout: 60_000 });
  await goTo(page, 'wi-fi-schedule');
  const row = rows(page).filter({ hasText: 'Home-2.4G' });
  await expect(row).toContainText('No network');
  await expect(row).toContainText('nothing is turned off');
  expect(await cardOverflow(page)).toEqual([]);
  if (process.env.SHOT_DIR)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForTimeout(800); // the colours fade over
      await page.screenshot({ path: `${process.env.SHOT_DIR}/orphan-${info.project.name}-${theme}.png` });
    }
});
