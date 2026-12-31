// A time on a page (src/components/TimePick.svelte): hour and minute are chosen from two lists.
import { expect, type Locator, type Page } from '@playwright/test';
import { force } from './tamper';

export const clock = (scope: Page | Locator, label: string): Locator =>
  scope.getByRole('group', { name: label, exact: true });

/** Chooses "HH:MM"; '' chooses "no time" where that is offered. */
export async function chooseTime(time: Locator, value: string): Promise<void> {
  const [hour = '', minute = ''] = value.split(':');
  await time.locator('select').first().selectOption(hour);
  if (hour) await time.locator('select').last().selectOption(minute);
  await expectClock(time, value);
}

export const expectClock = (time: Locator, value: string): Promise<void> =>
  expect(time).toHaveAttribute('data-time', value);

export const clockValue = async (time: Locator): Promise<string> => (await time.getAttribute('data-time')) ?? '';

/** The page changed in the browser: a time that no list offers. */
export async function forceClock(time: Locator, value: string): Promise<void> {
  const [hour = '', minute = ''] = value.split(':');
  await force(time.locator('select').first(), hour);
  if (hour && Number(hour) < 24) await force(time.locator('select').last(), minute);
}
