// U-R3e: firewall, VPN, protection, guest and IoT libraries read schema-checked replies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { loadFirewall, loadPortForwards } from '../src/lib/firewall';
import { loadVpn } from '../src/lib/vpn';
import { loadAdblockLists } from '../src/lib/protection';
import { UbusError, UBUS_MALFORMED } from '../src/lib/ubus';

const malformed = (e: unknown) => e instanceof UbusError && e.code === UBUS_MALFORMED;

test('loadPortForwards: a garbled firewall reply fails instead of showing "no port forwards"', async () => {
  const router = createMockRouter({ handlers: { 'uci.get': () => 'garbage' } });
  try {
    await assert.rejects(loadPortForwards(), malformed);
  } finally {
    router.restore();
  }
});

test('loadFirewall: zone and forwarding fields are always text, defaults apply when unset', async () => {
  const router = createMockRouter({
    uci: {
      firewall: {
        z1: { '.type': 'zone', name: 'lan', input: 'ACCEPT', network: ['lan'] },
        z2: { '.type': 'zone', input: 5 },
        f1: { '.type': 'forwarding', src: 'lan' }
      }
    }
  });
  try {
    const fw = await loadFirewall();
    assert.deepEqual(
      fw.zones.map((z) => [z.name, z.input, z.output, z.forward]),
      [
        ['lan', 'ACCEPT', 'ACCEPT', 'REJECT'],
        ['z2', '5', 'ACCEPT', 'REJECT']
      ]
    );
    assert.deepEqual(fw.forwards, [{ id: 'f1', src: 'lan', dest: '' }]);
  } finally {
    router.restore();
  }
});

test('loadVpn: WireGuard peer fields are text even when the config holds numbers', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        wg0: { '.type': 'interface', proto: 'wireguard', addresses: ['10.66.66.1/24'], listen_port: '51820' },
        p1: {
          '.type': 'wireguard_wg0',
          description: 42,
          public_key: 'k'.repeat(43) + '=',
          endpoint_host: 'vpn.example.org',
          allowed_ips: ['10.66.66.2/32']
        }
      }
    }
  });
  try {
    const st = await loadVpn();
    const peer = st.wg[0]?.peers[0];
    assert.equal(peer?.description, '42');
    assert.equal(peer?.endpoint, 'vpn.example.org:51820');
    assert.equal(st.wg[0]?.role, 'client');
    assert.equal(st.pbrInstalled, false);
  } finally {
    router.restore();
  }
});

test('loadAdblockLists: a file reply without text reads as empty, not "[object Object]"', async () => {
  const router = createMockRouter({
    handlers: {
      'file.stat': () => ({ type: 'file', size: 1 }),
      'file.read': (p) => (String(p.path).endsWith('allowlist') ? { data: { lines: 2 } } : { data: 'ads.example\n' })
    }
  });
  try {
    assert.deepEqual(await loadAdblockLists(), { allow: '', block: 'ads.example\n' });
  } finally {
    router.restore();
  }
});
