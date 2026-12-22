// Config Health helpers split out in U-R5n: which fixes run, passphrase gate, toasts, sign-in marks.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { AuditFinding } from '../src/lib/audit';
import {
  afterSignInAll,
  batchFixToast,
  fixAllPlan,
  fixFailuresFrom,
  fixPlanDanger,
  healthRoleLabel,
  scanSlots,
  selectAllSafe,
  sevChipCls,
  singleFixBlocked,
  singleFixToast
} from '../src/lib/configHealthView';

const f = (id: string, over: Partial<AuditFinding> = {}): AuditFinding =>
  ({ id, ruleId: id, title: `T ${id}`, routerName: 'gw', severity: 'warning', fixable: true, ...over }) as AuditFinding;

test('Fix All runs safe fixes plus passphrase fixes with a 12+ character key only', () => {
  const list = [f('a'), f('p', { allowPassphraseInput: true }), f('n', { fixable: false })];
  assert.deepEqual(
    (fixAllPlan(list, { p: 'short' }) as AuditFinding[]).map((x) => x.id),
    ['a']
  );
  assert.deepEqual(
    (fixAllPlan(list, { p: '  123456789012 ' }) as AuditFinding[]).map((x) => x.id),
    ['a', 'p']
  );
  assert.deepEqual(fixAllPlan([f('p', { allowPassphraseInput: true })], {}), {
    msg: 'Enter or generate strong Wi-Fi passphrases before fixing passphrase findings.',
    kind: 'info'
  });
  assert.deepEqual(fixAllPlan([], {}), { msg: 'No automatic fixes needed right now.', kind: 'info' });
  assert.equal(singleFixBlocked(f('p', { allowPassphraseInput: true }), { p: '12345678901' }), true);
  assert.equal(singleFixBlocked(f('a'), {}), false);
});

test('scan keeps a chosen option, fills defaults and passphrase slots; select-all skips passphrase fixes', () => {
  const list = [f('a', { defaultOption: 'x' }), f('b', { defaultOption: 'y' }), f('p', { allowPassphraseInput: true })];
  const s = scanSlots(list, { b: 'mine' }, { p: 'kept' });
  assert.deepEqual(s.choices, { a: 'x', b: 'mine' });
  assert.deepEqual(s.pass, { p: 'kept' });
  assert.deepEqual(scanSlots(list, {}, {}).pass, { p: '' });
  assert.deepEqual(selectAllSafe(list), { a: true, b: true });
});

test('fix result toasts and per-finding failure list', () => {
  assert.deepEqual(batchFixToast(2, [], 'across your network'), {
    msg: 'Applied 2 fixes across your network.',
    kind: 'success'
  });
  assert.equal(batchFixToast(1, [{ error: 'x' }], 'w')!.kind, 'info');
  assert.deepEqual(batchFixToast(0, [{ error: 'denied' }], 'w'), { msg: 'denied', kind: 'error' });
  assert.equal(batchFixToast(0, [{ error: 'a' }, { error: 'b' }], 'w')!.msg, '2 fixes failed. See the list below.');
  assert.equal(batchFixToast(0, [], 'w'), null);
  assert.deepEqual(
    fixFailuresFrom(
      [
        { findingId: 'a', error: 'e' },
        { findingId: 'zz', error: 'e2' }
      ],
      [f('a')]
    ),
    [
      { findingId: 'a', title: 'T a', router: 'gw', error: 'e' },
      { findingId: 'zz', title: 'zz', router: '', error: 'e2' }
    ]
  );
  const ok = { failed: [], outOfSyncIps: [], syncedAdoptedCount: 0 };
  assert.equal(singleFixToast('X', ok).msg, 'Fixed: X');
  assert.equal(singleFixToast('X', { ...ok, syncedAdoptedCount: 2 }).msg, 'Fixed: X (synced to 2 Adopted APs)');
  assert.equal(singleFixToast('X', { ...ok, outOfSyncIps: ['1'] }).msg, 'Fixed: X (1 Adopted AP marked Out of sync)');
  assert.deepEqual(singleFixToast('X', { ...ok, failed: [{ error: 'no' }] }), { msg: 'no', kind: 'error' });
});

test('Sign In All clears marks of beacons that signed in and marks the ones that failed', () => {
  const r = afterSignInAll({ a: 'old', b: 'old' }, { succeeded: ['a'], failed: [{ ip: 'c', error: '' }] });
  assert.deepEqual(r.failedAuthByIp, { b: 'old', c: 'Sign in failed' });
  assert.equal(r.toast!.kind, 'info');
  assert.equal(afterSignInAll({}, { succeeded: ['a'], failed: [] }).toast!.msg, 'Signed in to 1 beacon.');
  assert.equal(afterSignInAll({}, { succeeded: [], failed: [] }).toast, null);
});

test('labels and danger', () => {
  assert.equal(sevChipCls('critical'), 'st-paused');
  assert.equal(sevChipCls('warning'), 'st-sched');
  assert.equal(sevChipCls('info'), 'st-ok');
  assert.equal(healthRoleLabel('monitor'), 'Monitored AP');
  assert.equal(healthRoleLabel('adopt'), 'Adopted AP');
  assert.equal(fixPlanDanger(null), false);
  assert.equal(fixPlanDanger([f('a')]), false);
  assert.equal(fixPlanDanger([f('a', { ruleId: 'weak-wifi-key' })]), true);
  assert.equal(fixPlanDanger([f('a', { requiresRestart: true })]), true);
});
