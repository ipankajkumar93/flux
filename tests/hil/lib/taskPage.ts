// Services & Tasks > Scheduled Tasks: a schedule is chosen from lists.
import { expect, type Page } from '@playwright/test';

export const scheduleList = (page: Page, name: string) =>
  page.locator('.main').getByRole('combobox', { name, exact: true });

/** Chooses the lists for a cron schedule of a kind the page offers, and checks the one it shows. */
export async function chooseSchedule(page: Page, cron: string): Promise<void> {
  const [minute = '', hour = '', day = '', month = '', weekday = ''] = cron.split(' ');
  const choose = (name: string, value: string) => scheduleList(page, name).selectOption(value);
  const few = /^\*(?:\/(\d+))?$/.exec(minute);
  const often = few ? 'minutes' : hour === '*' ? 'hour' : month !== '*' ? 'year' : day !== '*' ? 'month' : 'day';
  await choose('How often', weekday !== '*' ? 'week' : often);
  if (few) await choose('Minutes between runs', few[1] ?? '1');
  else await choose('Minute', minute);
  if (hour !== '*') await choose('Hour', hour);
  if (month !== '*') await choose('Month', month); // before the day: it decides which days there are
  if (day !== '*') await choose('Day of the month', day);
  if (weekday !== '*') await choose('Day of the week', weekday);
  await expect(page.locator('.main [data-cron]')).toHaveText(cron);
}

/** A real schedule that cannot run during a test: once a year, half a year away. */
export const farAway = (): string => `0 0 15 ${((new Date().getMonth() + 6) % 12) + 1} *`;
