import test from 'node:test';
import assert from 'node:assert/strict';
import { saveDualWan, DualWanReplaceNeeded } from '../src/lib/dualwan';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const network = {
  wan: { '.type': 'interface', proto: 'dhcp', metric: '10' },
  wanb: { '.type': 'interface', proto: 'dhcp', metric: '20' }
};
const stock = {
  wan: { '.type': 'interface', enabled: '1', track_ip: ['9.9.9.9'] },
  wan_m1_w3: { '.type': 'member', interface: 'wan', metric: '1', weight: '3' },
  balanced: { '.type': 'policy', use_member: ['wan_m1_w3'] },
  default_rule_v4: { '.type': 'rule', dest_ip: '0.0.0.0/0', use_policy: 'balanced' }
};

// Regression (Phase 3, C-07 High, 2026-12-15): saving Dual WAN deleted every mwan3 member, policy and
// rule (incl. a hand-made or stock setup) and disabled every interface, with no confirmation or diff.
test('Dual WAN never replaces an mwan3 setup it did not create without explicit consent', async () => {
  const router = createMockRouter({ uci: { network: structuredClone(network), mwan3: structuredClone(stock) } });
  try {
    await assert.rejects(
      () => saveDualWan('failover', 'wan', 'wanb'),
      (e: unknown) =>
        e instanceof DualWanReplaceNeeded &&
        ['wan_m1_w3', 'balanced', 'default_rule_v4'].every((s) => e.sections.includes(s))
    );
    assert.deepEqual({ ...router.uci.mwan3 }, stock, 'nothing changed before consent');

    await saveDualWan('failover', 'wan', 'wanb', { replaceForeign: true });
    assert.equal(router.uci.mwan3.default_rule_v4, undefined, 'replaced after consent');
    assert.equal(router.uci.mwan3.flux_policy?.['.type'], 'policy');

    // Flux's own setup is re-saved without asking again.
    await saveDualWan('balance', 'wan', 'wanb');
  } finally {
    router.restore();
  }
});

test('Dual WAN does not act on a failed mwan3 read', async () => {
  const router = createMockRouter({ uci: { network: structuredClone(network), mwan3: structuredClone(stock) } });
  router.handlers['uci.get'] = (p: { config?: string }) => (p?.config === 'mwan3' ? ubusError(7) : { values: network });
  try {
    await assert.rejects(() => saveDualWan('failover', 'wan', 'wanb', { replaceForeign: true }));
    assert.ok(!router.calls.some((c) => c.object === 'uci' && ['set', 'add', 'delete', 'apply'].includes(c.method)));
  } finally {
    router.restore();
  }
});

test('DWAN-04: clearing health-check addresses (empty array) is refused instead of falling back to defaults', async () => {
  const router = createMockRouter({ uci: { network: structuredClone(network), mwan3: {} } });
  try {
    await assert.rejects(
      () => saveDualWan('failover', 'wan', 'wanb', { trackIps: [] }),
      /Enter at least one address for the health check/
    );
    assert.ok(!router.calls.some((c) => c.object === 'uci' && ['set', 'add', 'delete', 'apply'].includes(c.method)));
  } finally {
    router.restore();
  }
});
