// HW-96: on a touch screen one tap opened the help text and closed it again, so it could never be read.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a page that moves a little under the mouse does not close the help text; moving it away does', async ({ page, hasTouch }) => {
  test.skip(hasTouch, 'mouse only');
  await signIn(page, '#administration');
  const q = page.locator('.main').getByRole('button', { name: 'Help', exact: true }).nth(2);
  const tip = page.locator('.help-float');
  await q.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await page.waitForTimeout(600);
  await q.hover();
  await expect(tip).toBeVisible();
  const before = (await q.boundingBox())!.y;
  await page.locator('.main').evaluate((m) => m.scrollBy({ top: -3, behavior: 'instant' }));
  await page.waitForTimeout(200);
  expect((await q.boundingBox())!.y).not.toBe(before);
  await expect(tip, 'still open').toBeVisible();
  await page.locator('.main').evaluate((m) => m.scrollBy({ top: -200, behavior: 'instant' }));
  await expect(tip, 'the button is no longer under the mouse').toHaveCount(0);
});

for (const route of ['overview', 'main-wi-fi', 'administration']) {
  test(`Help opens and closes by tap, mouse and keyboard on ${route}`, async ({ page, hasTouch }, info) => {
    await signIn(page, `#${route}`);
    const help = page.locator('.main').getByRole('button', { name: 'Help', exact: true });
    await expect(help.first()).toBeVisible();
    const tip = page.locator('.help-float');
    for (let i = 0; i < Math.min(await help.count(), 4); i++) {
      const q = help.nth(i);
      if (!(await q.isVisible())) continue;
      // To the middle: at the window's edge hover() scrolls a few pixels itself, and scrolling closes the text.
      await q.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(400);
      if (hasTouch) {
        await q.tap();
        await expect(tip, `Help ${i} opens`).toBeVisible();
        expect((await tip.innerText()).trim()).not.toBe('');
        const box = (await tip.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
        await page.waitForTimeout(500);
        await expect(tip, 'and stays open').toBeVisible();
        if (process.env.SHOT_DIR && i === 0)
          await page.screenshot({ path: `${process.env.SHOT_DIR}/help-${route}-${info.project.name}.png` });
        await q.tap();
      } else {
        await q.hover();
        await expect(tip, `Help ${i} opens`).toBeVisible();
        await page.mouse.move(0, 0);
      }
      await expect(tip, 'closed').toHaveCount(0);
    }
    if (hasTouch) return;
    // Clicking with a mouse after hover must pin the tooltip open instead of immediately closing it.
    const first = help.first();
    await first.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(200);
    await first.click();
    await expect(tip, 'mouse click pins Help open').toBeVisible();
    await page.mouse.move(0, 0);
    await expect(tip, 'stays open after mouse leaves').toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tip, 'Escape closes pinned Help').toHaveCount(0);
    await page.keyboard.press('Tab');
    for (let i = 0; i < 90 && !(await tip.count()); i++) await page.keyboard.press('Tab');
    await expect(tip, 'keyboard focus shows it').toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);
  });
}

test('Parental Controls Help stays tappable when the schedule switch is off', async ({ page, hasTouch }) => {
  await signIn(page, '#parental-controls');
  const firstDev = page.locator('.main .pc-grid button').first();
  if (await firstDev.isVisible()) await firstDev.click();
  const on = page.getByRole('checkbox', { name: 'Enable parental schedule' });
  if (await on.isChecked()) await on.locator('xpath=ancestor::label').click();
  await expect(on).not.toBeChecked();
  const days = page.locator('.main .form-row').filter({ hasText: 'Blocked days' });
  await expect(days.locator('button.day').first(), 'the setting itself is off').toBeDisabled();
  const help = days.getByRole('button', { name: 'Help', exact: true });
  await help.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400); // scrolling closes it
  const tip = page.locator('.help-float');
  if (hasTouch) await help.tap();
  else await help.hover();
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('Days the block applies');
});

test('HW-115: opening Connection & VLAN without editing does not trigger Unsaved changes', async ({ page }) => {
  await signIn(page, '#connection-vlan');
  await expect(page.getByRole('heading', { name: 'Connection & VLAN' })).toBeVisible();
  const menu = page.getByRole('button', { name: 'Open menu' });
  if (await menu.isVisible()) await menu.click(); // phones: the menu is closed
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL(/overview/);
  await expect(page.getByRole('heading', { name: 'Unsaved changes' })).toHaveCount(0);
});
