// Time fields with a 12-hour clock ("10:30 PM"): room for the text and the browser's clock button on every page.
// Firefox leaves no gap of its own and covers the text in a field under about 130 px, so 150 px is the minimum.
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

test.use({ locale: 'en-US' });

async function check(page: Page, what: string, min: number) {
  const fields = page.locator('input[type=time]:visible');
  await expect(fields.nth(min - 1), what).toBeVisible();
  if (process.env.SHOT_DIR) {
    await fields.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${what}-${page.viewportSize()!.width}.png` });
  }
  for (const f of await fields.all()) {
    const box = (await f.boundingBox())!;
    expect(box.width, `${what}: width`).toBeGreaterThanOrEqual(150);
    expect(box.x + box.width, `${what}: inside the page`).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
  expect(await cardOverflow(page), what).toEqual([]);
  // "to" stays on the line of the second time.
  for (const pair of await page.locator('.time-to:visible').all()) {
    const word = (await pair.locator('.hint').boundingBox())!;
    const time = (await pair.locator('input').boundingBox())!;
    expect(word.y > time.y && word.y < time.y + time.height, `${what}: "to" next to its time`).toBe(true);
  }
}

test('quiet hours of the alerts', async ({ page }) => {
  await signIn(page, '#alerts');
  await check(page, 'alerts', 2);
});

test('parental schedule of a device', async ({ page }) => {
  await signIn(page, '#parental-controls');
  await page.locator('.devrow2').first().click();
  await check(page, 'device', 2);
});

test('bedtime of a person', async ({ page }) => {
  await signIn(page, '#parental-controls/people');
  await page
    .getByRole('button', { name: /Add person/ })
    .first()
    .click();
  await page.getByPlaceholder('e.g. Maya').fill('Ana');
  await page.locator('.main form label, .main fieldset label, .main label').filter({ hasText: /:/ }).first().click();
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await check(page, 'person', 2);
});

test('schedule in the device panel', async ({ page }) => {
  await signIn(page, '#devices');
  await page.locator('.devtable tbody tr').filter({ hasText: 'Kitchen Echo Dot' }).locator('.hint').first().click();
  await expect(page.locator('#dr-p-from')).toBeAttached();
  await check(page, 'device panel', 2);
});

test('Wi-Fi schedule', async ({ page }) => {
  await signIn(page, '#wi-fi-schedule');
  await page.getByRole('button', { name: 'Add schedule' }).click();
  await check(page, 'Wi-Fi schedule', 2);
});
