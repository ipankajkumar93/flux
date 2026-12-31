// Services & Tasks: every choice of the schedule lists is one that cron runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cronProblem } from '../src/lib/cronCheck';
import {
  DEFAULT_PICK,
  EVERY_MINUTES,
  HOURS,
  MINUTES,
  cronOf,
  describePick,
  daysFor,
  monthNames,
  rareDay,
  repeatChoices,
  weekdayChoices,
  type SchedulePick
} from '../src/lib/cronPick';

const pick = (p: Partial<SchedulePick>): SchedulePick => ({ ...DEFAULT_PICK, ...p });

test('each way to repeat makes its schedule', () => {
  assert.equal(cronOf(DEFAULT_PICK), '0 4 * * *');
  assert.equal(cronOf(pick({ repeat: 'minutes', every: 1 })), '* * * * *');
  assert.equal(cronOf(pick({ repeat: 'minutes', every: 15 })), '*/15 * * * *');
  assert.equal(cronOf(pick({ repeat: 'hour', minute: 5 })), '5 * * * *');
  assert.equal(cronOf(pick({ repeat: 'week', weekday: '0', hour: 23, minute: 59 })), '59 23 * * 0');
  assert.equal(cronOf(pick({ repeat: 'month', day: 31 })), '0 4 31 * *');
  assert.equal(cronOf(pick({ repeat: 'year', day: 29, month: 2 })), '0 4 29 2 *');
});

test('no choice in any list can be refused', () => {
  const all: SchedulePick[] = [];
  for (const every of EVERY_MINUTES) all.push(pick({ repeat: 'minutes', every }));
  for (const { value: repeat } of repeatChoices()) {
    for (const hour of HOURS) all.push(pick({ repeat, hour }));
    for (const minute of MINUTES) all.push(pick({ repeat, minute }));
  }
  for (const { value: weekday } of weekdayChoices()) all.push(pick({ repeat: 'week', weekday }));
  for (const day of daysFor({ repeat: 'month', month: 2 })) all.push(pick({ repeat: 'month', day }));
  for (let month = 1; month <= 12; month++)
    for (const day of daysFor({ repeat: 'year', month })) all.push(pick({ repeat: 'year', month, day }));
  for (const p of all) assert.equal(cronProblem(cronOf(p)), '', cronOf(p));
  assert.ok(all.length > 800);
});

test('a month offers only its own days, and rare days are explained', () => {
  assert.equal(monthNames().length, 12);
  assert.deepEqual(
    [1, 2, 4, 12].map((month) => daysFor({ repeat: 'year', month }).length),
    [31, 29, 30, 31]
  );
  assert.match(rareDay(pick({ repeat: 'month', day: 31 })), /without a day 31/);
  assert.match(rareDay(pick({ repeat: 'year', month: 2, day: 29 })), /leap years/);
  assert.equal(rareDay(pick({ repeat: 'month', day: 28 })), '');
  assert.equal(rareDay(pick({ repeat: 'week', day: 31 })), '');
});

test('the choice is said in words', () => {
  assert.equal(describePick(DEFAULT_PICK), 'Every day at 04:00');
  assert.equal(describePick(pick({ repeat: 'minutes', every: 1 })), 'Every minute');
  assert.equal(describePick(pick({ repeat: 'minutes', every: 15 })), 'Every 15 minutes');
  assert.equal(describePick(pick({ repeat: 'hour', minute: 5 })), 'Every hour at minute 05');
  assert.equal(describePick(pick({ repeat: 'week', weekday: '0' })), 'Every Sunday at 04:00');
  assert.equal(describePick(pick({ repeat: 'week', weekday: '1-5' })), 'Monday to Friday at 04:00');
  assert.equal(describePick(pick({ repeat: 'month', day: 31 })), 'Every month on day 31 at 04:00');
  assert.equal(describePick(pick({ repeat: 'year', month: 2, day: 29 })), 'Every year on 29 February at 04:00');
});
