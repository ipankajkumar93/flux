import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { VNSTAT_BIN, loadVnstat } from '../src/lib/history';

const CFG = { vnstat: { '@vnstat[0]': { '.type': 'vnstat', interface: ['phy1-sta0'] } } };

// Regression (HW-44, HIL 2026-12-23, VERIFIED 25.12.7): Start monitoring changes /etc/config/vnstat, so
// `apk del vnstat2` keeps it; Usage History then said "Tracking phy1-sta0 — waiting for vnstatd" forever
// instead of offering the install.
test('HW-44: a leftover /etc/config/vnstat without vnstat2 reads as not installed', async () => {
  const left = createMockRouter({ uci: CFG });
  try {
    const vn = await loadVnstat();
    assert.equal(vn.installed, false);
    assert.deepEqual(vn.trackedInterfaces, []);
  } finally {
    left.restore();
  }
  const real = createMockRouter({ uci: CFG, stats: { [VNSTAT_BIN]: { type: 'file' } } });
  try {
    const vn = await loadVnstat();
    assert.equal(vn.installed, true, 'binary + config → installed (waiting for its first sample)');
    assert.deepEqual(vn.trackedInterfaces, ['phy1-sta0']);
  } finally {
    real.restore();
  }
});
