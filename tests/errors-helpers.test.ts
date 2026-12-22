// errorText / errorCode / errorName read thrown values without `any` (U-R6b1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { errorCode, errorName, errorText } from '../src/lib/errors';
import { UbusError } from '../src/lib/ubus';

test('errorCode reads a code from UbusError and plain objects only', () => {
  assert.equal(errorCode(new UbusError(6, 'denied')), 6);
  assert.equal(errorCode({ code: -32002 }), -32002);
  assert.equal(errorCode(new Error('x')), undefined);
  assert.equal(errorCode(null), undefined);
  assert.equal(errorCode('boom'), undefined);
});

test('errorName reads AbortError from DOMException-like values', () => {
  assert.equal(errorName(new DOMException('aborted', 'AbortError')), 'AbortError');
  assert.equal(errorName({ name: 'TypeError' }), 'TypeError');
  assert.equal(errorName(undefined), undefined);
});

test('errorText keeps the old `e?.message || fallback` meaning', () => {
  assert.equal(errorText(new Error('bad'), 'fb'), 'bad');
  assert.equal(errorText(new Error(''), 'fb'), 'fb');
  assert.equal(errorText(null, 'fb'), 'fb');
  assert.equal(errorText('boom', String('boom')), 'boom');
});
