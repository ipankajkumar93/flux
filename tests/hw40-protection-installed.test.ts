import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { loadProtection } from '../src/lib/protection';

// Regression (HW-40, HIL 2026-12-23, VERIFIED 25.12.7): apk keeps a changed /etc/config/adblock (and
// banip/adguardhome) after removal; the Protection cards showed Off with a toggle instead of
// "Not installed". Installed now also needs the file each package ships.
test('HW-40: a Protection feature is installed only when its program is on the router', async () => {
  const uci = {
    adblock: { global: { '.type': 'adblock', adb_enabled: '1' } },
    banip: { global: { '.type': 'banip', ban_enabled: '1' } },
    adguardhome: { config: { '.type': 'adguardhome' } }
  };
  const leftover = createMockRouter({ uci });
  try {
    const f = await loadProtection();
    assert.deepEqual(f.map((x) => [x.id, x.installed, x.enabled]), [['adblock', false, false], ['banip', false, false], ['adguardhome', false, false]]);
  } finally {
    leftover.restore();
  }
  const real = createMockRouter({
    uci,
    stats: { '/usr/bin/adblock.sh': { type: 'file' }, '/usr/bin/banip-service.sh': { type: 'file' }, '/usr/bin/AdGuardHome': { type: 'file' } }
  });
  try {
    const f = await loadProtection();
    assert.deepEqual(f.map((x) => [x.id, x.installed, x.enabled]), [['adblock', true, true], ['banip', true, true], ['adguardhome', true, true]]);
  } finally {
    real.restore();
  }
});
