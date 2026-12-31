// SVC-02: a schedule that cron refuses or never runs is not saved. The verdicts are those of BusyBox crond 1.37 (25.12.7).
import test from 'node:test';
import assert from 'node:assert/strict';
import { cronProblem } from '../src/lib/cronCheck';

test('schedules cron would not run are named with the field that is wrong', () => {
  for (const [schedule, says] of [
    ['* * * *', /5 fields/],
    ['* * * * * *', /5 fields/],
    ['99 4 * * *', /"99" is not a valid minute \(0 to 59\)/],
    ['0 25 * * *', /"25" is not a valid hour \(0 to 23\)/],
    ['0 4 0 * *', /"0" is not a valid day of the month/],
    ['0 4 32 * *', /"32" is not a valid day of the month/],
    ['0 4 * 13 *', /"13" is not a valid month/],
    ['0 4 * * 8', /"8" is not a valid day of the week/],
    ['0 4 * * sunday', /"sunday" is not a valid day of the week/],
    ['a b c d e', /"a" is not a valid minute/],
    ['0 0 31 2 *', /no day 31/],
    ['0 0 31 4 *', /no day 31/],
    ['*/0 * * * *', /"\*\/0" is not a valid minute/],
    ['*/70 * * * *', /minute/],
    ['1,,2 * * * *', /minute/],
    ['1-2-3 * * * *', /minute/],
    ['*/5/2 * * * *', /minute/]
  ] as const)
    assert.match(cronProblem(schedule), says, schedule);
});

test('everything cron does run is accepted', () => {
  for (const schedule of [
    '* * * * *',
    ' 0 4 * * * ',
    '*/15 * * * *',
    '0 22-6 * * *',
    '1-5/2,9 * * * *',
    '0 4 * jan,Mar mon-fri',
    '0 4 * * 7',
    '0 4 * * fri-mon',
    '0 0 31 1 *',
    '0 0 29 2 *',
    '0 0 31 2 mon'
  ])
    assert.equal(cronProblem(schedule), '', schedule);
});
