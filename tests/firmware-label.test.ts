import test from 'node:test';
import assert from 'node:assert/strict';
import { shortFirmware } from '../src/lib/firmwareLabel';

test('top bar shows the firmware only up to its version, whatever the version is', () => {
  assert.equal(shortFirmware('OpenWrt 25.12.6 r33311-981c978eff'), 'OpenWrt 25.12.6');
  assert.equal(shortFirmware('OpenWrt 30.99.99 r99999-abcdef0123'), 'OpenWrt 30.99.99');
  assert.equal(shortFirmware('OpenWrt 24.10.0-rc2 r28000-aaaa'), 'OpenWrt 24.10.0-rc2');
  assert.equal(shortFirmware('OpenWrt SNAPSHOT r30000-bbbb'), 'OpenWrt SNAPSHOT');
  assert.equal(shortFirmware('ImmortalWrt 23.05.4 r1'), 'ImmortalWrt 23.05.4');
  assert.equal(shortFirmware('Custom build'), 'Custom build');
  assert.equal(shortFirmware(''), '');
});
