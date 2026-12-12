import test from 'node:test';
import assert from 'node:assert/strict';
import { weeklyUsage, yearlyUsage } from '../src/lib/history';
import { tipAlign } from '../src/lib/chartTip';

const day = (y: number, m: number, d: number, rx: number, tx: number) => ({ date: { year: y, month: m, day: d }, rx, tx });

test('Usage History weekly totals add each day to the week starting on its Monday', () => {
  // 2026-12-07 is a Monday; 12-13 (Sun) is the same week; 12-14 starts the next one.
  const weeks = weeklyUsage([day(2026, 12, 7, 10, 1), day(2026, 12, 13, 5, 2), day(2026, 12, 14, 7, 3), { rx: 9, tx: 9 }]);
  assert.deepEqual(weeks, [{ label: 'Dec 7', rx: 15, tx: 3 }, { label: 'Dec 14', rx: 7, tx: 3 }]);
  // A week spanning a new year keeps one bucket.
  assert.equal(weeklyUsage([day(2026, 12, 31, 1, 1), day(2027, 1, 2, 1, 1)]).length, 1);
});

test('Usage History yearly totals come from vnstat years', () => {
  assert.deepEqual(yearlyUsage([{ date: { year: 2025 }, rx: '100', tx: 50 }, { date: {}, rx: 1, tx: 1 }]), [{ label: '2025', rx: 100, tx: 50 }]);
});

test('bar tooltips anchor inward at the chart edges', () => {
  assert.equal(tipAlign(0, 30), 'start');
  assert.equal(tipAlign(15, 30), 'center');
  assert.equal(tipAlign(29, 30), 'end');
  assert.equal(tipAlign(1, 2), 'end');
});
