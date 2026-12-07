import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPortSpeed } from '../src/lib/net';

test('formatPortSpeed formats gigabit+ speeds in GbE and sub-gigabit speeds in M', () => {
  assert.equal(formatPortSpeed(1000), '1GbE');
  assert.equal(formatPortSpeed(2500), '2.5GbE');
  assert.equal(formatPortSpeed(5000), '5GbE');
  assert.equal(formatPortSpeed(10000), '10GbE');
  assert.equal(formatPortSpeed(25000), '25GbE');
  assert.equal(formatPortSpeed(100), '100M');
  assert.equal(formatPortSpeed(10), '10M');
});

test('formatPortSpeed handles raw driver strings and empty/invalid values', () => {
  assert.equal(formatPortSpeed('1000F'), '1GbE');
  assert.equal(formatPortSpeed('2500baseT'), '2.5GbE');
  assert.equal(formatPortSpeed('100M'), '100M');
  assert.equal(formatPortSpeed('2.5GbE'), '2.5GbE');
  assert.equal(formatPortSpeed('1G'), '1GbE');
  assert.equal(formatPortSpeed(0), '');
  assert.equal(formatPortSpeed(-1), '');
  assert.equal(formatPortSpeed(null), '');
  assert.equal(formatPortSpeed(undefined), '');
  assert.equal(formatPortSpeed('unknown'), '');
});
