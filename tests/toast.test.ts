// Phase 6: toast store. Kind inference, the shortcut helpers, the 5-toast cap and timed dismissal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { dismissToast, failText, toast, toasts } from '../src/lib/toast';

test('without a kind, failure wording is an error and anything else a success', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  toasts.set([]);
  for (const msg of [
    'Could not save',
    'Failed to apply',
    '  invalid address',
    'Something went wrong',
    'Enter a name'
  ]) {
    toast(msg);
    assert.equal(get(toasts).at(-1)!.kind, 'error', msg);
  }
  toast('Saved');
  assert.equal(get(toasts).at(-1)!.kind, 'success');
});

test('helpers set the kind; only the newest 5 toasts are kept', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  toasts.set([]);
  toast.success('a');
  toast.error('b');
  toast.warn('c');
  toast.info('d');
  assert.deepEqual(
    get(toasts).map((x) => x.kind),
    ['success', 'error', 'warning', 'info']
  );
  toast('e', 'info');
  toast('f', 'info');
  assert.deepEqual(
    get(toasts).map((x) => x.msg),
    ['b', 'c', 'd', 'e', 'f']
  );
});

test('errors stay 4.5 s, others 3 s, a custom duration wins; dismiss removes one early', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  toasts.set([]);
  toast('Could not save');
  toast('Saved');
  toast('Custom', 'info', 10_000);
  t.mock.timers.tick(3_000);
  assert.deepEqual(
    get(toasts).map((x) => x.msg),
    ['Could not save', 'Custom']
  );
  t.mock.timers.tick(1_500);
  assert.deepEqual(
    get(toasts).map((x) => x.msg),
    ['Custom']
  );
  dismissToast(get(toasts)[0]!.id);
  assert.deepEqual(get(toasts), []);
});

test('failText adds the reason only when there is one', () => {
  assert.equal(failText('Could not save', new Error('disk full')), 'Could not save: disk full');
  assert.equal(failText('Could not save', 'timeout'), 'Could not save: timeout');
  assert.equal(failText('Could not save', new Error('')), 'Could not save');
  assert.equal(failText('Could not save', { code: 5 }), 'Could not save');
});
