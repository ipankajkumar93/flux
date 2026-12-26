// Guest Wi-Fi page helpers (U-R5ab).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { GuestNet } from '../src/lib/guest';
import {
  guestActiveChip,
  guestKeyDirty,
  guestLuciRows,
  guestNetDirty,
  guestRemoveLabel,
  guestWifiProblem
} from '../src/lib/guestView';

const base: GuestNet = {
  ifaceId: 'guest_2g',
  ssid: 'Guest',
  key: 'longenough123',
  encryption: 'psk2',
  disabled: false,
  isolate: true,
  device: 'radio0',
  band: '24',
  bandLabel: '2.4 GHz'
};

test('dirty only against a known original', () => {
  assert.equal(guestNetDirty(base, undefined), false);
  assert.equal(guestNetDirty(base, { ...base }), false);
  assert.equal(guestNetDirty({ ...base, isolate: false }, base), true);
});

test('key is checked when changed, new, or the band was open', () => {
  assert.equal(guestKeyDirty(base, base), false);
  assert.equal(guestKeyDirty(base, undefined), true);
  assert.equal(guestKeyDirty({ ...base, key: 'other-key-1' }, base), true);
  assert.equal(guestKeyDirty(base, { ...base, encryption: 'none' }), true);
  assert.equal(guestKeyDirty(base, { ...base, encryption: 'owe' }), true);
});

test('apply check: SSID first, then the key', () => {
  assert.equal(guestWifiProblem({ ...base, ssid: '' }, base), 'Guest Wi-Fi name must be 1–32 bytes');
  assert.equal(guestWifiProblem({ ...base, ssid: 'x'.repeat(33) }, base), 'Guest Wi-Fi name must be 1–32 bytes');
  assert.equal(guestWifiProblem(base, base), '');
  assert.notEqual(guestWifiProblem({ ...base, key: 'short' }, base), '');
  assert.equal(guestWifiProblem({ ...base, encryption: 'none', key: '' }, base), '');
});

test('labels and LuCI rows', () => {
  assert.equal(guestRemoveLabel(true, 3), 'Removed guest network');
  assert.equal(guestRemoveLabel(false, 1), 'Removed 1 guest Wi-Fi name');
  assert.equal(guestRemoveLabel(false, 2), 'Removed 2 guest Wi-Fi names');
  assert.equal(guestActiveChip(0, 2), 'Off');
  assert.equal(guestActiveChip(1, 2), '1/2 active');
  const rows = guestLuciRows('192.168.3.1');
  assert.equal(rows.length, 3);
  assert.match(rows[1]!.what, /192\.168\.3\.1\/24/);
});
