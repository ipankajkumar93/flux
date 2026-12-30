import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveIpv6 } from '../src/lib/ipv6';
import { saveDnsCfg } from '../src/lib/lan';
import { createMockRouter, ubusError } from './helpers/mockRouter';

// Regression (Phase 3, C-01 High, 2026-12-15): `uciDelete/uciSet(...).catch(() => {})` swallowed real
// staging failures. Absent options are already no-ops (ignoreMissing), so whatever reached the catch was
// real, and stage() had already reverted the batch: later steps staged on a reverted config and the
// apply committed a partial change.
function failingDeletes() {
  const router = createMockRouter({
    uci: {
      network: { wan6: { '.type': 'interface', proto: 'dhcpv6' } },
      dhcp: {
        lan: { '.type': 'dhcp', ra: 'server', dhcpv6: 'server', dns: ['fd00::1'] },
        cfg01: { '.type': 'dnsmasq', server: ['9.9.9.9'] }
      }
    }
  });
  router.handlers['uci.delete'] = () => ubusError(6);
  return router;
}

test('saveIpv6 stops instead of applying a partial change when a delete really fails', async () => {
  const router = failingDeletes();
  try {
    await assert.rejects(() => saveIpv6({ hasWan6: true, wanEnabled: true, lanMode: 'server', dns: [] }));
    assert.ok(!router.calls.some((c) => c.object === 'uci' && c.method === 'apply'));
  } finally {
    router.restore();
  }
});

test('saveDnsCfg stops instead of applying a partial change when a delete really fails', async () => {
  const router = failingDeletes();
  try {
    await assert.rejects(() =>
      saveDnsCfg({
        id: 'cfg01',
        domain: 'lan',
        rebindProtection: true, rebindDomains: [],
        boguspriv: true,
        authoritative: true,
        logqueries: false,
        servers: [],
        noresolv: false
      })
    );
    assert.ok(!router.calls.some((c) => c.object === 'uci' && c.method === 'apply'));
  } finally {
    router.restore();
  }
});

test('no UCI staging call in the network libs swallows its error', () => {
  for (const f of ['src/lib/ipv6.ts', 'src/lib/lan.ts', 'src/lib/apMode.ts', 'src/lib/wan.ts', 'src/lib/dualwan.ts']) {
    const src = readFileSync(join(process.cwd(), f), 'utf8');
    const bad = src
      .split('\n')
      .filter((l) => /uci(Set|Add|Delete|Rename|Order)\(/.test(l) && /\.catch\(\(\) => \{\}\)/.test(l));
    assert.deepEqual(bad, [], `${f} swallows staging errors`);
  }
});
