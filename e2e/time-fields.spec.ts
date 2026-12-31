// Every time is chosen from an hour list and a minute list (TimePick.svelte): nothing to type, room for the digits, and
// "to" beside its time on every page.
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

async function check(page: Page, what: string, min: number) {
  const fields = page.locator('.tp:visible');
  await expect(fields.nth(min - 1), what).toBeVisible();
  if (process.env.SHOT_DIR) {
    await fields.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${what}-${page.viewportSize()!.width}.png` });
  }
  for (const f of await fields.all()) {
    const box = (await f.boundingBox())!;
    await expect(f.locator('select'), `${what}: hour and minute`).toHaveCount(2);
    for (const list of await f.locator('select').all())
      expect((await list.boundingBox())!.width, `${what}: room for the digits`).toBeGreaterThanOrEqual(60);
    expect(box.x + box.width, `${what}: inside the page`).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
  await expect(page.locator('input[type=time]'), `${what}: no field to type in`).toHaveCount(0);
  expect(await cardOverflow(page), what).toEqual([]);
  // "to" stays on the line of the second time.
  for (const pair of await page.locator('.time-to:visible').all()) {
    const word = (await pair.locator('.hint').boundingBox())!;
    const time = (await pair.locator('.tp').boundingBox())!;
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
  await expect(page.getByRole('group', { name: 'Blocked from' })).toBeAttached();
  await check(page, 'device panel', 2);
});

test('Wi-Fi schedule', async ({ page }) => {
  await signIn(page, '#wi-fi-schedule');
  await page.getByRole('button', { name: 'Add schedule' }).click();
  await check(page, 'Wi-Fi schedule', 2);
});

test('scheduled reboot', async ({ page }) => {
  await signIn(page, '#system-admin/administration');
  await page.getByRole('checkbox', { name: 'Reboot automatically' }).check({ force: true });
  await check(page, 'reboot', 1);
});

test('no quiet hours: an empty time can be chosen', async ({ page }) => {
  await signIn(page, '#alerts');
  const from = page.getByRole('group', { name: 'Quiet from' });
  await from.locator('select').first().selectOption('23');
  await expect(from).toHaveAttribute('data-time', '23:00');
  await from.locator('select').first().selectOption('');
  await expect(from).toHaveAttribute('data-time', '');
  await expect(from.locator('select').last()).toBeDisabled();
});
