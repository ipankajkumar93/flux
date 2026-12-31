// Wi-Fi Schedule: several per network (HW-98), they follow a renamed network (HW-99), one without a network says so.
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';
import { chooseTime, clock } from '../tests/hil/lib/clock';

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
  await chooseTime(clock(main(page), 'Off at'), '13:00');
  await chooseTime(clock(main(page), 'Back on at'), '14:00');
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

test('Adopted access points: the note names who needs a sign-in, the list only the others', async ({ page }, info) => {
  await signIn(page, '#wi-fi-schedule');
  const part = main(page).locator('.wsa');
  const note = part.locator('.ap-note');
  const shot = async (state: string) => {
    if (!process.env.SHOT_DIR) return;
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForTimeout(800); // the colours fade over
      await part.screenshot({ path: `${process.env.SHOT_DIR}/schedule-${state}-${info.project.name}-${theme}.png` });
    }
  };
  await expect(note).toContainText('Not signed in to garage-ap, loft-ap, office-beacon.');
  await expect(part.getByRole('heading', { name: 'Adopted access points' })).toBeVisible();
  await expect(part.locator('ul'), 'no empty list').toHaveCount(0);
  await expect(part.getByText('Not signed in', { exact: true })).toHaveCount(0);
  await shot('locked');

  await note.getByRole('button', { name: /^Sign in to all/ }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('checkbox', { name: /office-beacon/ }).check();
  await dlg.getByRole('button', { name: 'Another password' }).click();
  await dlg.getByLabel('Password', { exact: true }).fill('right');
  await dlg.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dlg).toBeHidden();
  await expect(part.locator('.wsa-row')).toHaveCount(1);
  await expect(part.locator('.wsa-row')).toContainText('office-beacon');
  await expect(part.locator('.wsa-row .statechip')).toHaveText(/^(Up to date|Not up to date)$/);
  await expect(note).toContainText('Not signed in to garage-ap, loft-ap.');
  expect(await cardOverflow(page)).toEqual([]);
  await shot('one');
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

// User, 2026-12-30: an Adopted AP follows the Gateway. A schedule from before the adoption still runs, so it stays in sight.
test('on an Adopted AP: managed by the Gateway; an older schedule can only be removed', async ({ page }, info) => {
  await signIn(page, '?meshrole=adopt#wi-fi-schedule');
  await expect(main(page)).toContainText('Managed by Gateway');
  await expect(main(page)).toContainText('Wi-Fi schedules are set on the Gateway.');
  await expect(main(page).getByRole('link', { name: /^Open the Gateway/ })).toBeVisible();
  await expect(main(page).locator('h1')).toHaveCount(1);
  await expect(rows(page)).toHaveCount(1);
  for (const name of ['Add schedule', 'Edit']) await expect(main(page).getByRole('button', { name })).toHaveCount(0);
  await expect(rows(page).locator('.toggle')).toHaveCount(0);
  const x = async (at: number) => (await main(page).locator('.panel').nth(at).boundingBox())!.x;
  expect(await x(1), 'both cards in one line').toBeCloseTo(await x(0), 0);
  expect(await cardOverflow(page)).toEqual([]);
  if (process.env.SHOT_DIR)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${process.env.SHOT_DIR}/apsched-${info.project.name}-${theme}.png` });
    }
  await rows(page).getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(main(page).locator('.ws-panel'), 'nothing left: only the message').toHaveCount(0);
  await expect(main(page)).toContainText('Managed by Gateway');
});
