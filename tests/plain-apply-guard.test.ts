import test from 'node:test';
import assert from 'node:assert/strict';
import { uciApply, uciSet, riskyStagedConfigs } from '../src/lib/ubus';
import { createMockRouter } from './helpers/mockRouter';

test('riskyStagedConfigs picks the configs whose plain apply could cut the management path', () => {
  assert.deepEqual(riskyStagedConfigs({ system: [], network: [], firewall: [] }), ['network', 'firewall']);
  assert.deepEqual(riskyStagedConfigs({ system: [], flux: [] }), []);
  assert.deepEqual(riskyStagedConfigs(undefined), []);
});

// Regression (Phase 2, S-26 High, 2026-12-14): `uci apply {rollback:false}` commits what is staged in
// the session, so saving a hostname or LED setting could also commit leftover network/firewall/
// wireless/dhcp edits with no rollback window.
test('plain uciApply refuses while risky configs are staged, and leaves them staged', async () => {
  let applied = 0;
  const router = createMockRouter({
    handlers: {
      'uci.changes': () => ({
        changes: { system: [['set', 'cfg01', 'hostname', 'x']], network: [['set', 'lan', 'ipaddr', '10.9.9.1']] }
      }),
      'uci.apply': () => {
        applied++;
        return {};
      }
    }
  });
  try {
    await uciSet('system', 'cfg01', { hostname: 'x' });
    await assert.rejects(() => uciApply(), /network/);
    assert.equal(applied, 0, 'nothing committed');
    assert.ok(
      !router.calls.some((c) => c.object === 'uci' && c.method === 'revert'),
      'staged changes are kept for the user'
    );

    router.handlers['uci.changes'] = () => ({ changes: { system: [['set', 'cfg01', 'hostname', 'x']] } });
    await uciApply();
    assert.equal(applied, 1, 'safe-only changes still apply');
  } finally {
    router.restore();
  }
});
