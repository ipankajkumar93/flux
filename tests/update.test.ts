import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTO_UPDATE_INTERVAL_MS, parseApkUpgradable, shouldAutoCheckUpdate } from '../src/lib/update';

test('shouldAutoCheckUpdate triggers on missing timestamp and after 12 hours', () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldAutoCheckUpdate(null, now), true);
  assert.equal(shouldAutoCheckUpdate(undefined, now), true);
  assert.equal(shouldAutoCheckUpdate(now - AUTO_UPDATE_INTERVAL_MS + 10_000, now), false);
  assert.equal(shouldAutoCheckUpdate(now - AUTO_UPDATE_INTERVAL_MS, now), true);
});

test('parseApkUpgradable parses Flux package upgrades cleanly', () => {
  const out = [
    'flux-0.1.4-r1 noarch {flux} (GPL-3.0-or-later) [upgradable from: flux-0.1.3-r1]',
    'busybox-1.36.1-r2 aarch64 {busybox} [upgradable from: busybox-1.36.1-r1]'
  ].join('\n');
  assert.deepEqual(parseApkUpgradable(out), [
    { name: 'flux', from: '0.1.3-r1', to: '0.1.4-r1' }
  ]);
});
