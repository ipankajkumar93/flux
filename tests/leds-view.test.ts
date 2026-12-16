// LED Configuration helpers split out in U-R5m, plus the number-input regression found by the tour.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  draftAfterLoad,
  emptyLedDraft,
  formatModeSummary,
  isLedDirty,
  ledSnapshot,
  sysfsChoicesOf,
  toggleMode,
  triggerForNew,
  triggerForRule,
  validateLedFields,
  type LedFields
} from '../src/lib/ledsView';
import type { LedCfg, SysfsLedInfo } from '../src/lib/system';

const led = (over: Partial<LedCfg> = {}): LedCfg => ({
  id: 'led_wan',
  name: 'WAN',
  sysfs: 'green:wan',
  trigger: 'netdev',
  defaultOn: false,
  dev: 'wan',
  interval: '',
  mode: ['link'],
  delayon: '500',
  delayoff: '500',
  triggers: [],
  ...over
});
const hw = (sysfs: string, active: string, triggers: string[]): SysfsLedInfo => ({
  sysfs,
  activeTrigger: active,
  triggers: triggers.map((value) => ({ value, label: value }))
});

test('a netdev interval typed into a number input (number or cleared null) validates instead of throwing', () => {
  const f = (interval: unknown): LedFields => ({ ...led(), interval: interval as string });
  assert.equal(validateLedFields(f(50)), '');
  assert.equal(validateLedFields(f(null)), '');
  assert.match(validateLedFields(f(5)), /^Interval must be between 10 and 60000/);
  assert.match(validateLedFields(f('abc')), /^Interval/);
});

test('field checks: name or sysfs needed, sysfs charset, timer delays', () => {
  assert.equal(validateLedFields(led({ name: ' ', sysfs: '' })), 'Enter a name or sysfs LED identifier.');
  assert.match(validateLedFields(led({ sysfs: 'bad name' })), /^Sysfs LED name may only contain/);
  assert.match(validateLedFields(led({ trigger: 'timer', delayon: '0' })), /^Blink timer delays/);
  assert.equal(validateLedFields(led({ trigger: 'timer', delayon: '1', delayoff: '60000' })), '');
});

test('mode summary and toggle', () => {
  assert.equal(formatModeSummary([]), '-- Please choose --');
  assert.equal(formatModeSummary(['link', 'tx']), 'Link On, Transmit');
  assert.equal(formatModeSummary(['link', 'tx', 'rx', 'half_duplex']), 'Link On, Transmit +2');
  assert.deepEqual(toggleMode(['link'], 'tx'), ['link', 'tx']);
  assert.deepEqual(toggleMode(['link', 'tx'], 'link'), ['tx']);
});

test('dirty tracking ignores the trigger list and only counts known rules', () => {
  const l = led();
  const orig = { [l.id]: ledSnapshot(l) };
  assert.equal(isLedDirty({ ...l, triggers: [{ value: 'x', label: 'x' }] }, orig), false);
  assert.equal(isLedDirty({ ...l, name: 'WAN 2' }, orig), true);
  assert.equal(isLedDirty({ ...l, id: 'new' }, orig), false);
});

test('LED choices and trigger fallbacks', () => {
  const list = [hw('b:x', 'none', ['none', 'timer']), hw('a:y', 'netdev', ['netdev'])];
  assert.deepEqual(sysfsChoicesOf(list, [{ sysfs: 'c:z' }, { sysfs: 'a:y' }], [led({ sysfs: '' })]), [
    'a:y',
    'b:x',
    'c:z'
  ]);
  assert.equal(triggerForNew(undefined, 'heartbeat'), 'heartbeat');
  assert.equal(triggerForNew(list[0], 'timer'), 'timer');
  assert.equal(triggerForNew(list[0], 'heartbeat'), 'none');
  assert.equal(triggerForNew(hw('q', 'gone', ['timer']), 'heartbeat'), 'timer');
  assert.equal(triggerForRule(hw('q', 'gone', []), 'heartbeat'), 'default-on');
  assert.equal(triggerForRule(list[1]!, 'timer'), 'netdev');
});

test('after a load the form gets a device the router has and the first LED with a supported trigger', () => {
  const d = draftAfterLoad(
    emptyLedDraft(),
    [hw('b:x', 'heartbeat', ['none', 'heartbeat'])],
    [],
    [],
    [{ value: 'eth0', label: 'eth0', kind: 'eth' }]
  );
  assert.equal(d.dev, 'eth0');
  assert.equal(d.sysfs, 'b:x');
  assert.equal(d.trigger, 'heartbeat');
  const kept = draftAfterLoad({ ...d, sysfs: 'mine' }, [], [{ sysfs: 'a' }], [], []);
  assert.equal(kept.sysfs, 'mine', 'a chosen LED is never overwritten');
});
