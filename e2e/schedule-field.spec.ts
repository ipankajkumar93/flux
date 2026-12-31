// Services & Tasks: when a task runs is chosen from lists; nothing can be typed (SVC-02).
import { expect, test } from '@playwright/test';
import { force, pressAnyway } from '../tests/hil/lib/tamper';
import { cardOverflow, signIn } from './helpers';

test('a schedule is chosen, not typed', async ({ page }) => {
  await signIn(page, '#services-tasks/scheduled-tasks');
  const main = page.locator('.main');
  const list = (name: string) => main.getByRole('combobox', { name, exact: true });
  const cron = main.locator('[data-cron]');
  await expect(cron).toHaveText('0 4 * * *');
  await expect(main.getByRole('textbox'), 'only the command is typed').toHaveCount(1);
  const shot = async (n: string) => {
    if (process.env.SHOTS)
      await page.screenshot({ path: `${process.env.SHOTS}/${n}-${page.viewportSize()!.width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(
      0
    );
    expect(await cardOverflow(page), n).toEqual([]);
  };

  await list('How often').selectOption('Every few minutes');
  await list('Minutes between runs').selectOption('5');
  await expect(cron).toHaveText('*/5 * * * *');
  const lists = (await list('Minutes between runs').boundingBox())!;
  const line = (await cron.locator('xpath=..').boundingBox())!;
  expect(line.y - lists.y - lists.height, 'the line stands below the lists, with space').toBeGreaterThanOrEqual(14);
  await shot('cron-min');
  await list('How often').selectOption('Every hour');
  await expect(list('Hour')).toHaveCount(0);
  await list('Minute').selectOption('10');
  await expect(cron).toHaveText('10 * * * *');
  await list('How often').selectOption('Every week');
  await list('Day of the week').selectOption('Monday to Friday');
  await list('Hour').selectOption('22');
  await list('Minute').selectOption('30');
  await expect(cron).toHaveText('30 22 * * 1-5');
  await shot('cron-week');

  await list('How often').selectOption('Every month');
  await list('Day of the month').selectOption('31');
  await expect(main).toContainText('Months without a day 31 are skipped.');
  await list('How often').selectOption('Every year');
  await list('Month').selectOption('February');
  await expect(list('Day of the month'), 'the last day February has').toHaveValue('29');
  await expect(list('Day of the month').locator('option')).toHaveCount(29);
  await expect(cron).toHaveText('30 22 29 2 *');
  const left = async (name: string) => Math.round((await list(name).boundingBox())!.x);
  expect([await left('Day of the month'), await left('Hour')], 'the lists start at one line').toEqual(
    Array(2).fill(await left('How often'))
  );
  await shot('cron-year');

  await list('How often').selectOption('Every day');
  await main.getByRole('textbox', { name: 'Command' }).fill('/bin/true');
  await main.getByRole('button', { name: 'Add task' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Scheduled task saved' })).toBeVisible();
  await expect(main.locator('.devrow2').filter({ hasText: '/bin/true' })).toContainText('30 22 * * *');
});

test('hour 25 or month 13 put into a list in the browser is refused', async ({ page }) => {
  await signIn(page, '#services-tasks/scheduled-tasks');
  const list = (name: string) => page.locator('.main').getByRole('combobox', { name, exact: true });
  const add = page.getByRole('button', { name: 'Add task' });
  await page.locator('.main').getByRole('textbox', { name: 'Command' }).fill('/bin/true hil');
  await force(list('Hour'), '25');
  await expect(page.locator('#cron-bad')).toContainText('"25" is not a valid hour (0 to 23)');
  await pressAnyway(page, add, /not a valid hour/);
  await list('Hour').selectOption('04');
  await expect(add).toBeEnabled();
  await list('How often').selectOption('Every year');
  await force(list('Month'), '13');
  await expect(page.locator('#cron-bad')).toContainText('"13" is not a valid month (1 to 12)');
  await pressAnyway(page, add, /not a valid month/);
  await expect(page.locator('.main .devrow2').filter({ hasText: 'hil' })).toHaveCount(0);
});
