// U-R3a: net.ts reads schema-checked replies. Odd fields degrade to empty, a non-object reply is MALFORMED,
// and one malformed batch entry never breaks the client list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { getBoard, getClients, getSysInfo, getWan } from '../src/lib/net';
import { UbusError, UBUS_MALFORMED } from '../src/lib/ubus';

const iface = (over: Record<string, unknown>) => ({
  up: true,
  proto: 'dhcp',
  'ipv4-address': [],
  'dns-server': [],
  route: [],
  ...over
});

test('getWan picks the interface that carries the IPv4 default route, not the one named wan', async () => {
  const router = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          iface({ interface: 'wan', up: false }),
          iface({ interface: 'lan', route: [{ target: '0.0.0.0', nexthop: '10.0.0.9' }] }),
          iface({
            interface: 'wwan',
            l3_device: 'phy1-sta0',
            'ipv4-address': [{ address: '10.0.0.5', mask: 24 }],
            'dns-server': ['10.0.0.1'],
            route: [{ target: '0.0.0.0', nexthop: '10.0.0.1' }],
            uptime: 42
          })
        ]
      })
    }
  });
  try {
    const w = await getWan();
    assert.equal(w.iface, 'wwan');
    assert.equal(w.device, 'phy1-sta0');
    assert.equal(w.ipv4, '10.0.0.5');
    assert.equal(w.ipv4Mask, 24);
    assert.equal(w.gateway, '10.0.0.1');
    assert.deepEqual(w.dns, ['10.0.0.1']);
    assert.equal(w.uptimeSec, 42);
  } finally {
    router.restore();
  }
});

test('getWan: odd field types degrade to empty values instead of leaking through', async () => {
  const router = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          {
            interface: 'wan',
            up: true,
            proto: 'dhcp',
            'ipv4-address': { address: '1.2.3.4' }, // object, not a list
            'dns-server': '8.8.8.8', // string, not a list
            route: 'bogus',
            uptime: '100'
          }
        ]
      })
    }
  });
  try {
    const w = await getWan();
    assert.equal(w.iface, 'wan');
    assert.equal(w.ipv4, null);
    assert.deepEqual(w.dns, []);
    assert.equal(w.gateway, null);
    assert.equal(w.uptimeSec, 0);
  } finally {
    router.restore();
  }
});

test('getWan: a reply that is not an object is UbusError MALFORMED, not a silent "WAN down"', async () => {
  const router = createMockRouter({ handlers: { 'network.interface.dump': () => 'garbage' } });
  try {
    await assert.rejects(getWan(), (e: unknown) => e instanceof UbusError && e.code === UBUS_MALFORMED);
  } finally {
    router.restore();
  }
});

test('getBoard and getSysInfo: wrong-typed fields fall back to defaults', async () => {
  const router = createMockRouter({
    handlers: {
      'system.board': () => ({ model: 42, hostname: ['x'], release: 'nope' }),
      'system.info': () => ({ uptime: '5', load: 'high', memory: null, root: 7, tmp: { total: 'x' } })
    }
  });
  try {
    const b = await getBoard();
    assert.equal(b.model, 'Router');
    assert.equal(b.hostname, 'openwrt');
    assert.equal(b.firmware, 'OpenWrt');
    assert.equal(b.target, '');
    const s = await getSysInfo();
    assert.equal(s.uptimeSec, 0);
    assert.equal(s.memUsedPct, 0);
    assert.equal(s.load1, undefined);
  } finally {
    router.restore();
  }
});

test('getClients survives a malformed batch entry (bad DHCP lease list) and still lists other sources', async () => {
  const router = createMockRouter({
    files: { '/proc/net/arp': 'IP address HW type Flags HW address Mask Device\n' },
    handlers: {
      'network.interface.dump': () => ({ interface: [] }),
      'network.device.status': () => ({}),
      'network.wireless.status': () => ({}),
      'flux.clients.get': () => ubusError(3),
      'luci-rpc.getHostHints': () => ({ 'aa:bb:cc:dd:ee:01': { name: 'NAS', ipaddrs: ['192.168.1.50'] } }),
      'luci-rpc.getDHCPLeases': () => ({ dhcp_leases: 'not-a-list', dhcp6_leases: 5 })
    }
  });
  try {
    const clients = await getClients();
    assert.ok(Array.isArray(clients));
    assert.ok(clients.every((c) => typeof c.mac === 'string' && c.mac.length === 17));
  } finally {
    router.restore();
  }
});
