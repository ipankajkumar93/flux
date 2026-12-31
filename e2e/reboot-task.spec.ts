// The scheduled reboot of Administration is a task: seen, changed and removed under Scheduled Tasks (A12).
import { expect, test } from '@playwright/test';
import { pressAnyway } from '../tests/hil/lib/tamper';
import { cardOverflow, signIn } from './helpers';
import { chooseTime, clock, expectClock, forceClock } from '../tests/hil/lib/clock';

test('one reboot, two pages', async ({ page }) => {
  await signIn(page, '#system-admin/administration');
  const main = page.locator('.main');
  const row = main.locator('[data-reboot-task]');
  const toast = (text: string) => page.locator('.toast').filter({ hasText: text }).first();
  const goTo = (hash: string) => page.evaluate((h) => (location.hash = h), hash);
  const day = main.getByRole('combobox', { name: 'Day of the reboot' });
  const time = clock(main, 'Time of the reboot');
  const shot = async (n: string) => {
    if (process.env.SHOTS)
      await page.screenshot({ path: `${process.env.SHOTS}/${n}-${page.viewportSize()!.width}.png` });
    expect(await cardOverflow(page), n).toEqual([]);
  };
  await main.getByRole('checkbox', { name: 'Reboot automatically' }).check({ force: true });
  await day.selectOption('Monday');
  await chooseTime(time, '03:30');
  await main.getByRole('button', { name: 'Save schedule' }).click();
  await expect(toast('Scheduled reboot saved')).toBeVisible();

  await goTo('#services-tasks/scheduled-tasks');
  await expect(row).toContainText('Every Monday at 03:30');
  // Design rule: Remove is red, Edit is a normal button, also for the tasks of the owner.
  await expect(row.getByRole('button', { name: 'Change the scheduled reboot' })).toHaveClass(/^btn sm( svelte-\w+)?$/);
  await expect(row.getByRole('button', { name: 'Remove the scheduled reboot' })).toHaveClass(/\bbtn sm danger\b/);
  await main.getByRole('textbox', { name: 'Command' }).fill('/bin/true');
  await main.getByRole('button', { name: 'Add task' }).click();
  await expect(main.getByRole('button', { name: 'Remove task' })).toHaveClass(/\bbtn sm danger\b/);
  const right = async (name: string) => {
    const box = (await main.getByRole('button', { name }).boundingBox())!;
    return Math.round(box.x + box.width);
  };
  expect(await right('Remove task'), 'the Remove buttons stand below each other').toBe(
    await right('Remove the scheduled reboot')
  );
  // The list is a card of its own below the one for a new task (user 2026-12-30).
  const card = (title: string) => main.locator('.panel').filter({ has: page.getByRole('heading', { name: title }) });
  await expect(card('Scheduled Jobs').locator('.devrow2')).toHaveCount(2);
  await expect(card('Cron Jobs').locator('.devrow2')).toHaveCount(0);
  const add = (await card('Cron Jobs').boundingBox())!;
  const jobs = (await card('Scheduled Jobs').boundingBox())!;
  expect(jobs.y - add.y - add.height, 'below it, with space').toBeGreaterThanOrEqual(14);
  const width = async (name: string) => Math.round((await main.getByRole('button', { name }).boundingBox())!.width);
  if (page.viewportSize()!.width >= 375)
    expect(await width('Remove the scheduled reboot'), 'the usual width').toBe(await width('Remove task'));
  await card('Scheduled Jobs').scrollIntoViewIfNeeded();
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 15_000 });
  if (process.env.SHOTS)
    await card('Scheduled Jobs').screenshot({ path: `${process.env.SHOTS}/jobs-${page.viewportSize()!.width}.png` });
  await shot('reboot-row');
  await row.getByRole('button', { name: 'Change the scheduled reboot' }).click();
  await expect(row.getByRole('combobox'), 'only the choices of Administration: day, hour, minute').toHaveCount(3);
  await expect(row.locator('input'), 'nothing is typed').toHaveCount(0);
  await expect(day).toHaveValue('1');
  await expectClock(time, '03:30');
  await forceClock(time, '25:00');
  await pressAnyway(page, row.getByRole('button', { name: 'Save' }), /between 00:00 and 23:59/);
  await chooseTime(time, '22:15');
  await day.selectOption('Every day');
  await shot('reboot-edit');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row).toContainText('Every day at 22:15');

  await row.getByRole('button', { name: 'Also under Administration' }).click();
  await expectClock(time, '22:15');
  await expect(day).toHaveValue('*');

  await goTo('#services-tasks/scheduled-tasks');
  await row.getByRole('button', { name: 'Remove the scheduled reboot' }).click();
  await expect(row).toHaveCount(0);
  await goTo('#system-admin/administration');
  await expect(main.getByRole('button', { name: 'Save schedule' })).toBeVisible();
  await expect(main.getByRole('checkbox', { name: 'Reboot automatically' })).not.toBeChecked();
});
