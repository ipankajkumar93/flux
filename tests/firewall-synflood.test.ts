import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFirewall, saveDefaults } from '../src/lib/firewall';
import { createMockRouter } from './helpers/mockRouter';

// Regression (Phase 3, C-68 Medium, 2026-12-15): load read the old `syn_flood` alias first while save
// wrote only `synflood_protect`, so turning SYN-flood protection off still showed ON after reload.
test('SYN-flood protection shows what was saved, and the old alias is removed', async () => {
  const router = createMockRouter({
    uci: { firewall: { d: { '.type': 'defaults', syn_flood: '1', input: 'REJECT' } } },
    handlers: { 'file.exec': () => ({ code: 0 }) }
  });
  try {
    const { defaults } = await loadFirewall();
    assert.ok(defaults);
    await saveDefaults({ ...defaults!, synFlood: false });
    assert.equal(router.uci.firewall.d.synflood_protect, '0');
    assert.equal(router.uci.firewall.d.syn_flood, undefined, 'stale alias removed');
    assert.equal((await loadFirewall()).defaults?.synFlood, false);
  } finally {
    router.restore();
  }
});
