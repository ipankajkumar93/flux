import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWan, saveWan } from '../src/lib/wan';
import { createMockRouter, ubusError } from './helpers/mockRouter';

function wanRouter(wan: Record<string, unknown>) {
  return createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static', ipaddr: ['192.168.1.1/24'] },
        wan: { '.type': 'interface', device: 'wwan0', ...wan }
      },
      wireless: {}
    },
    handlers: { 'network.interface.dump': () => ({ interface: [] }) }
  });
}

// Regression (Phase 3, C-06 High): username/password were deleted whenever proto was not pppoe, but
// pppoa/3g/qmi/ncm/mbim/modemmanager use them too: any save (even MTU) wiped the credentials.
test('saving a mobile/other WAN keeps its credentials; switching to DHCP/static clears them', async () => {
  const router = wanRouter({ proto: 'qmi', username: 'apnuser', password: 'apnpass', apn: 'internet' });
  try {
    const wan = await loadWan();
    await saveWan({ ...wan, mtu: '1400' });
    assert.equal(router.uci.network.wan.username, 'apnuser');
    assert.equal(router.uci.network.wan.password, 'apnpass');

    await saveWan({ ...wan, proto: 'dhcp' });
    assert.equal(router.uci.network.wan.username, undefined, 'DHCP never uses them');
  } finally {
    router.restore();
  }
});

// Regression (Phase 3, C-05 High): a failed read showed proto "dhcp", and Apply then wrote dhcp and
// deleted static/PPPoE settings. Reads must fail loudly and nothing may be staged.
test('loadWan and saveWan fail instead of acting on a failed read', async () => {
  const router = wanRouter({ proto: 'pppoe', username: 'isp', password: 'secret' });
  try {
    const wan = await loadWan();
    router.handlers['uci.get'] = () => ubusError(7);
    await assert.rejects(() => loadWan());
    await assert.rejects(() => saveWan(wan));
    assert.ok(
      !router.calls.some(
        (c) => c.object === 'uci' && (c.method === 'set' || c.method === 'delete' || c.method === 'apply')
      )
    );
  } finally {
    router.restore();
  }
});
