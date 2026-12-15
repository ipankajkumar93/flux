import test from 'node:test';
import assert from 'node:assert/strict';
import { loadLan, saveLan } from '../src/lib/lan';
import { createMockRouter, ubusError } from './helpers/mockRouter';

function lanRouter(dhcp: Record<string, unknown>) {
  return createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', proto: 'static', ipaddr: ['192.168.1.1/24'] } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', start: '100', limit: '150', leasetime: '12h', ...dhcp } }
    },
    handlers: {
      'network.interface.dump': () => ({ interface: [] }),
      'flux.mesh.status': () => ({ role: 'standalone' })
    }
  });
}

// Regression (Phase 3, C-02 High): every LAN save rewrote ra/dhcpv6 to "server", silently undoing a
// relay/hybrid choice made on the IPv6 screen. Only the DHCP on/off switch may change them.
test('saveLan keeps the IPv6 RA/DHCPv6 mode unless DHCP is switched on or off', async () => {
  const router = lanRouter({ ra: 'relay', dhcpv6: 'hybrid' });
  try {
    const lan = await loadLan();
    await saveLan({ ...lan, leasetime: '24h' });
    assert.equal(router.uci.dhcp.lan.ra, 'relay');
    assert.equal(router.uci.dhcp.lan.dhcpv6, 'hybrid');
    await saveLan({ ...lan, dhcp: false });
    assert.equal(router.uci.dhcp.lan.ra, 'disabled');
  } finally {
    router.restore();
  }
});

// Regression (Phase 3, C-03 High): dhcp_option was replaced by only the "6," entry (or deleted),
// dropping every other DHCP option on each save.
test('saveLan changes only the DNS (option 6) entry and keeps other DHCP options', async () => {
  const router = lanRouter({ dhcp_option: ['3,192.168.1.254', '6,1.1.1.1', '42,192.168.1.10'] });
  try {
    const lan = await loadLan();
    await saveLan({ ...lan, dhcpDnsOption: '9.9.9.9' });
    assert.deepEqual(router.uci.dhcp.lan.dhcp_option, ['3,192.168.1.254', '42,192.168.1.10', '6,9.9.9.9']);
    await saveLan({ ...lan, dhcpDnsOption: '' });
    assert.deepEqual(router.uci.dhcp.lan.dhcp_option, ['3,192.168.1.254', '42,192.168.1.10']);
  } finally {
    router.restore();
  }
});

// Regression (Phase 3, C-04 High): a failed read showed invented defaults (192.168.1.1, pool
// 100/150/12h) that a save would then really apply. Reads must fail loudly, and save must not act.
test('loadLan and saveLan fail instead of acting on a failed read', async () => {
  const router = lanRouter({});
  try {
    const lan = await loadLan();
    router.handlers['uci.get'] = () => ubusError(7);
    await assert.rejects(() => loadLan());
    await assert.rejects(() => saveLan({ ...lan, leasetime: '24h' }));
    assert.ok(!router.calls.some((c) => c.object === 'uci' && (c.method === 'set' || c.method === 'apply')));
  } finally {
    router.restore();
  }
});
