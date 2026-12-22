import test from 'node:test';
import assert from 'node:assert/strict';
import { keyProblem } from '../src/lib/wireless';

const HEX64 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

// Regression (Phase 3, C-30 Medium, 2026-12-15): a raw 64-hex-digit PSK (valid WPA, often set in LuCI)
// failed the 63-character limit, so nothing could be saved on that radio, not even a channel change.
test('a raw 64-hex-digit WPA key is valid, typed new or kept from LuCI', () => {
  for (const enc of ['psk2', 'psk-mixed', 'sae-mixed', 'sae']) {
    assert.equal(keyProblem(enc, HEX64, '5', false), '', `${enc} unchanged`);
    assert.equal(keyProblem(enc, HEX64, '5', true), '', `${enc} new`);
  }
  assert.notEqual(keyProblem('psk2', HEX64.slice(1) + 'g', '5', false), '', '64 chars but not hex: still too long');
  assert.notEqual(keyProblem('psk2', 'short', '5', false), '', 'too short still rejected');
});
