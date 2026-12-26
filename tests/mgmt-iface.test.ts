import test from 'node:test';
import assert from 'node:assert/strict';
import { carriesManagementPath } from '../src/lib/mgmtGuard';
import { interfaceAction } from '../src/lib/lan';
import { createMockRouter } from './helpers/mockRouter';

const lan = { ipv4: ['192.168.1.1/24'], ipv6: ['fd00:1::1/64'] };
const guest = { ipv4: ['192.168.3.1/24'], ipv6: [] };

test('carriesManagementPath: the interface the browser reaches the router through', () => {
  assert.equal(carriesManagementPath(lan, '192.168.1.1'), 'yes');
  assert.equal(carriesManagementPath(lan, '192.168.1.57'), 'yes', 'any address on that subnet');
  assert.equal(carriesManagementPath(guest, '192.168.1.1'), 'no');
  assert.equal(carriesManagementPath(lan, '[fd00:1::1]'), 'yes', 'IPv6 literal from location.hostname');
  assert.equal(carriesManagementPath(guest, '[fd00:1::1]'), 'unknown', 'IPv6 not matched exactly: cannot rule it out');
  assert.equal(carriesManagementPath(lan, 'router.lan'), 'unknown', 'a host name cannot be mapped');
  assert.equal(carriesManagementPath({ ipv4: [], ipv6: [] }, '192.168.1.1'), 'no');
});

// Regression (Phase 2, S-25 High, 2026-12-14): "restart" sent `down` then `up` as two HTTP calls; on the
// interface carrying the browser's connection the `up` never arrives (silent lockout until power-cycle),
// and only a literal 'lan' + 'down' was ever confirmed.
test('interfaceAction refuses to restart, or stop unconfirmed, the management interface', async () => {
  const router = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          { interface: 'lan', up: true, proto: 'static', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] },
          { interface: 'guest', up: true, proto: 'static', 'ipv4-address': [{ address: '192.168.3.1', mask: 24 }] }
        ]
      })
    }
  });
  const g = globalThis as { location?: { hostname: string } | undefined };
  const saved = g.location;
  g.location = { ...(saved ?? {}), hostname: '192.168.1.1' } as { hostname: string };
  try {
    await assert.rejects(() => interfaceAction('lan', 'restart'), /connected through/);
    await assert.rejects(() => interfaceAction('lan', 'down'), /connected through/);
    assert.ok(!router.calls.some((c) => c.object === 'network.interface.lan' && c.method !== 'dump'));

    await interfaceAction('lan', 'down', { confirmedLosingAccess: true });
    assert.ok(router.calls.some((c) => c.object === 'network.interface.lan' && c.method === 'down'));

    await interfaceAction('guest', 'restart');
    const guestCalls = router.calls.filter((c) => c.object === 'network.interface.guest').map((c) => c.method);
    assert.deepEqual(guestCalls, ['down', 'up']);
  } finally {
    g.location = saved;
    router.restore();
  }
});
