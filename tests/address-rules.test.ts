// HW-64..HW-68: addresses that can cut the home off or stop DHCP are refused before anything is written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter, ubusError, type MockRouterOptions } from './helpers/mockRouter';
import { addStaticRoute, loadDnsAndRecords, saveDnsCfg } from '../src/lib/lan';
import { isRebindDomain } from '../src/lib/validate';
import { addStaticDevice, reserveIp } from '../src/lib/devices';
import { setDmz, type PortFwd } from '../src/lib/firewall';
import { pfPortClash, type PfPayload } from '../src/lib/portForwardView';

const dump = () => ({
  interface: [
    { interface: 'loopback', up: true, l3_device: 'lo', 'ipv4-address': [{ address: '127.0.0.1', mask: 8 }] },
    { interface: 'lan', up: true, l3_device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] },
    { interface: 'guest', up: true, l3_device: 'br-guest', 'ipv4-address': [{ address: '192.168.30.1', mask: 24 }] },
    { interface: 'wwan', up: true, l3_device: 'phy1-sta0', 'ipv4-address': [{ address: '192.168.0.210', mask: 24 }] },
    { interface: 'ppp', up: true, l3_device: 'pppoe-ppp', 'ipv4-address': [{ address: '100.64.0.9', mask: 32 }] },
    { interface: 'wan', up: false }
  ]
});
const home = (extra: Partial<MockRouterOptions> = {}): MockRouterOptions => ({
  uci: {
    network: {
      loopback: { '.type': 'interface', proto: 'static', ipaddr: '127.0.0.1/8' },
      lan: { '.type': 'interface', proto: 'static', ipaddr: ['192.168.1.1/24'] },
      guest: { '.type': 'interface', proto: 'static', ipaddr: '192.168.30.1', netmask: '255.255.255.0' },
      wwan: { '.type': 'interface', proto: 'dhcp' }
    },
    dhcp: {
      lan: { '.type': 'dhcp', interface: 'lan' },
      guest: { '.type': 'dhcp', interface: 'guest' },
      nas: { '.type': 'host', mac: 'AA:BB:CC:00:00:01', ip: '192.168.1.20', name: 'nas' }
    },
    firewall: {
      zlan: { '.type': 'zone', name: 'lan', network: ['lan'] },
      zwan: { '.type': 'zone', name: 'wan', network: ['wwan'], masq: '1' }
    }
  },
  handlers: {
    'network.interface.dump': dump,
    'flux.mesh.nodes': () => ({
      nodes: [
        { ip: '192.168.1.1', name: 'Home', self: true, role: 'controller' },
        { ip: '192.168.1.2', name: 'Hall', mac: '48:8C:78:00:00:02', role: 'agent' }
      ]
    }),
    'luci-rpc.getDHCPLeases': () => ({
      dhcp_leases: [
        { macaddr: 'aa:bb:cc:00:00:05', ipaddr: '192.168.1.50', hostname: 'phone', expires: 3000 },
        { macaddr: 'aa:bb:cc:00:00:06', ipaddr: '192.168.1.60', hostname: 'old', expires: -5 }
      ]
    })
  },
  ...extra
});
const wrote = (calls: { object: string; method: string }[]) =>
  calls.filter((c) => c.object === 'uci' && ['set', 'add', 'delete', 'apply', 'commit'].includes(c.method)).length;

const route = (o: Partial<Parameters<typeof addStaticRoute>[0]>) =>
  addStaticRoute({ iface: 'lan', target: '10.20.0.0', netmask: '255.255.255.0', gateway: '192.168.1.2', ...o });

test('HW-64: a static route for a network the router is on is refused, nothing is written', async () => {
  const router = createMockRouter(home());
  try {
    for (const [target, netmask] of [
      ['192.168.1.0', '255.255.255.0'], // the LAN itself: the lockout seen on hardware
      ['192.168.1.77', '255.255.255.0'],
      ['192.168.1.128', '255.255.255.128'], // half of the LAN
      ['192.168.1.132', '255.255.255.255'],
      ['192.168.30.0', '255.255.255.0'],
      ['192.168.0.0', '255.255.255.0'], // the uplink
      ['127.0.0.1', '255.255.255.255']
    ] as const)
      await assert.rejects(() => route({ target, netmask }), /already connected/, `${target}/${netmask}`);
    await assert.rejects(() => route({ target: '192.168.1.0' }), /"lan"/, 'names the network');
    assert.equal(wrote(router.calls), 0);
  } finally {
    router.restore();
  }
});

test('HW-64: a gateway that is the router itself or cannot be reached is refused', async () => {
  const router = createMockRouter(home());
  try {
    await assert.rejects(() => route({ gateway: '192.168.1.1' }), /this router/);
    await assert.rejects(() => route({ gateway: '192.168.0.210' }), /this router/);
    await assert.rejects(() => route({ gateway: '10.9.9.9' }), /not on/);
    await assert.rejects(() => route({ gateway: '192.168.0.1' }), /not on/, 'on another interface');
    await assert.rejects(() => route({ gateway: '192.168.1.0' }), /not on/);
    await assert.rejects(() => route({ gateway: '192.168.1.255' }), /not on/);
    assert.equal(wrote(router.calls), 0);
  } finally {
    router.restore();
  }
});

test('valid static routes still pass: other network, wider network, uplink, point to point, interface that is down', async () => {
  const router = createMockRouter(home());
  try {
    await route({});
    await route({ target: '192.168.0.0', netmask: '255.255.0.0' }); // wider: connected networks stay more specific
    await route({ iface: 'wwan', target: '10.30.0.0', gateway: '192.168.0.1' });
    await route({ iface: 'ppp', target: '10.40.0.0', gateway: '100.64.0.1' });
    await route({ iface: 'wan', target: '10.50.0.0', gateway: '203.0.113.1' });
    assert.equal(Object.values(router.uci.network!).filter((s) => s['.type'] === 'route').length, 5);
  } finally {
    router.restore();
  }
});

test('a static route is not written when the networks could not be read', async () => {
  const router = createMockRouter(home());
  router.handlers['network.interface.dump'] = () => ubusError(7);
  try {
    await assert.rejects(() => route({}));
    assert.equal(wrote(router.calls), 0);
  } finally {
    router.restore();
  }
});

test('HW-65/66: reserveIp refuses taken, router, access point, network, broadcast and outside addresses', async () => {
  const router = createMockRouter(home());
  try {
    const add = (ip: string) => reserveIp('AA:BB:CC:00:00:09', ip, 'tv', null);
    await assert.rejects(() => add('192.168.1.20'), /nas/, 'already reserved: names the holder');
    await assert.rejects(() => add('192.168.1.50'), /phone/, 'leased by another device');
    await assert.rejects(() => add('192.168.1.1'), /this router/);
    await assert.rejects(() => add('192.168.30.1'), /this router/);
    await assert.rejects(() => add('192.168.1.2'), /Hall/);
    await assert.rejects(() => add('192.168.1.0'), /network address/);
    await assert.rejects(() => add('192.168.1.255'), /broadcast/);
    await assert.rejects(() => add('192.168.0.5'), /outside/);
    await assert.rejects(() => add('10.0.0.5'), /outside/);
    await assert.rejects(() => add('nonsense'), /valid IPv4/);
    await assert.rejects(
      () => reserveIp('AA:BB:CC:00:00:01', '192.168.1.50', 'nas', 'nas'),
      /phone/,
      'an edit is checked too'
    );
    assert.equal(wrote(router.calls), 0);
  } finally {
    router.restore();
  }
});

test('reserveIp still takes a free address, the own address, a guest address and an expired lease', async () => {
  const router = createMockRouter(home());
  try {
    const ipOf = (mac: string) => Object.values(router.uci.dhcp!).find((s) => s.mac === mac)?.ip;
    await reserveIp('AA:BB:CC:00:00:09', '192.168.1.90', 'tv', null);
    assert.equal(ipOf('AA:BB:CC:00:00:09'), '192.168.1.90');
    await reserveIp('AA:BB:CC:00:00:05', '192.168.1.50', 'phone', null); // its own lease
    await reserveIp('AA:BB:CC:00:00:01', '192.168.1.20', 'nas', 'nas'); // its own reservation
    await reserveIp('48:8c:78:00:00:02', '192.168.1.2', 'hall', null); // the access point's own address
    await reserveIp('AA:BB:CC:00:00:0A', '192.168.30.40', 'visitor', null);
    await reserveIp('AA:BB:CC:00:00:0B', '192.168.1.60', 'cam', null);
    assert.equal(ipOf('AA:BB:CC:00:00:0B'), '192.168.1.60');
  } finally {
    router.restore();
  }
});

test('reserveIp writes nothing when the existing reservations could not be read', async () => {
  const router = createMockRouter(home());
  const get = router.handlers['uci.get'];
  router.handlers['uci.get'] = (p, ctx) =>
    p.config === 'dhcp' ? ubusError(7) : get ? get(p, ctx) : { values: ctx.uci[String(p.config)] ?? {} };
  try {
    await assert.rejects(() => reserveIp('AA:BB:CC:00:00:09', '192.168.1.90', 'tv', null));
    assert.equal(wrote(router.calls), 0);
  } finally {
    router.restore();
  }
});

test('HW-66: adding a device that already has a static IP is refused and leaves the old entry alone', async () => {
  const router = createMockRouter(home());
  try {
    await assert.rejects(() => addStaticDevice('aa:bb:cc:00:00:01', '192.168.1.91', 'other'), /"nas".*192\.168\.1\.20/);
    assert.equal(wrote(router.calls), 0);
    await addStaticDevice('aa:bb:cc:00:00:07', '192.168.1.91', 'new');
    assert.equal(router.uci.dhcp!.nas!.ip, '192.168.1.20');
  } finally {
    router.restore();
  }
});

test('HW-67: DMZ refuses the router, an access point and addresses that are no device at home', async () => {
  const router = createMockRouter(home());
  try {
    for (const [ip, why] of [
      ['192.168.1.1', /this router/],
      ['192.168.0.210', /this router/],
      ['192.168.1.2', /Hall/],
      ['192.168.1.0', /network address/],
      ['192.168.1.255', /broadcast/],
      ['127.0.0.1', /this router/],
      ['127.0.0.5', /outside/],
      ['1.1.1.1', /outside/],
      ['', /valid IPv4/]
    ] as const)
      await assert.rejects(() => setDmz(ip), why, ip);
    assert.equal(wrote(router.calls), 0);
    await setDmz('192.168.1.20');
    assert.equal(router.uci.firewall!.dmz!.dest_ip, '192.168.1.20');
  } finally {
    router.restore();
  }
});

test('HW-68: the review names the forward that already has the port', () => {
  const rule = (o: Partial<PortFwd>): PortFwd => ({
    id: 'r1',
    name: 'Web',
    proto: 'tcp',
    port: '443',
    destPort: '443',
    destIp: '192.168.1.20',
    srcIp: '',
    reflection: true,
    enabled: true,
    ...o
  });
  const p = (o: Partial<PfPayload>): PfPayload => ({
    name: 'New',
    proto: 'tcp',
    port: '443',
    destPort: '443',
    destIp: '192.168.1.30',
    srcIp: '',
    reflection: true,
    ...o
  });
  const clash = (r: Partial<PortFwd>, n: Partial<PfPayload>, editId: string | null = null) =>
    pfPortClash([rule(r)], p(n), editId)?.name;
  assert.equal(clash({}, {}), 'Web');
  assert.equal(clash({ port: '400-500' }, {}), 'Web');
  assert.equal(clash({}, { port: '440-450' }), 'Web');
  assert.equal(clash({ proto: 'tcp udp' }, { proto: 'udp' }), 'Web');
  assert.equal(clash({ proto: 'all' }, { proto: 'udp' }), 'Web');
  assert.equal(clash({ srcIp: '203.0.113.0/24' }, { srcIp: '203.0.113.9' }), 'Web');
  assert.equal(clash({ srcIp: '203.0.113.9' }, {}), 'Web');
  assert.equal(clash({}, { port: '444' }), undefined);
  assert.equal(clash({}, { proto: 'udp' }), undefined);
  assert.equal(clash({ enabled: false }, {}), undefined);
  assert.equal(clash({}, {}, 'r1'), undefined, 'the rule being edited');
  assert.equal(clash({ srcIp: '203.0.113.9' }, { srcIp: '198.51.100.7' }), undefined);
});

test('HW-76: a second route to the same network is refused and the first one named', async () => {
  const opts = home();
  Object.assign(opts.uci!.network!, {
    r1: { '.type': 'route', interface: 'lan', target: '10.20.0.0', netmask: '255.255.255.0', gateway: '192.168.1.3' },
    r2: { '.type': 'route', interface: 'lan', target: '10.21.0.7/24', gateway: '192.168.1.3' },
    off: { '.type': 'route', interface: 'lan', target: '10.22.0.0/24', gateway: '192.168.1.3', disabled: '1' },
    backup: { '.type': 'route', interface: 'lan', target: '10.23.0.0/24', gateway: '192.168.1.3', metric: '20' },
    table: { '.type': 'route', interface: 'lan', target: '10.24.0.0/24', gateway: '192.168.1.3', table: '100' }
  });
  const running = dump();
  Object.assign(running.interface[1]!, {
    route: [{ target: '10.30.0.0', mask: 16, nexthop: '0.0.0.0' }]
  });
  opts.handlers!['network.interface.dump'] = () => running;
  const router = createMockRouter(opts);
  try {
    await assert.rejects(() => route({ target: '10.20.0.9' }), /10\.20\.0\.0\/24: through 192\.168\.1\.3 on "lan"/);
    await assert.rejects(
      () => route({ target: '10.21.0.0' }),
      /already a route to 10\.21\.0\.0\/24/,
      'written as a.b.c.d/24'
    );
    await assert.rejects(
      () => route({ target: '10.30.0.0', netmask: '255.255.0.0' }),
      /10\.30\.0\.0\/16: through "lan"/,
      'a route of a VPN that runs now'
    );
    assert.equal(wrote(router.calls), 0);
    await route({ target: '10.20.0.0', netmask: '255.255.0.0' }); // wider: the more exact one wins, both work
    await route({ target: '10.20.0.128', netmask: '255.255.255.128' });
    for (const t of ['10.22.0.0', '10.23.0.0', '10.24.0.0']) await route({ target: t });
  } finally {
    router.restore();
  }
});

test('HW-77: allowed domains are read, written as rebind_domain and removed again', async () => {
  const router = createMockRouter({
    uci: {
      dhcp: { d: { '.type': 'dnsmasq', domain: 'lan', rebind_protection: '1', rebind_domain: '/a.example/b.example/' } }
    }
  });
  try {
    const { dns } = await loadDnsAndRecords();
    assert.deepEqual(dns.rebindDomains, ['/a.example/b.example/'], 'an entry made in LuCI stays as it is');
    await saveDnsCfg({ ...dns, rebindDomains: [...dns.rebindDomains, 'home.example'] });
    assert.deepEqual(router.uci.dhcp!.d!.rebind_domain, ['/a.example/b.example/', 'home.example']);
    assert.equal(router.uci.dhcp!.d!.rebind_protection, '1', 'the protection stays on');
    const before = router.calls.length;
    await assert.rejects(() => saveDnsCfg({ ...dns, rebindDomains: ['bad_name'] }), /not a valid domain/);
    assert.equal(wrote(router.calls.slice(before)), 0);
    await saveDnsCfg({ ...dns, rebindDomains: [] });
    assert.equal(router.uci.dhcp!.d!.rebind_domain, undefined);
  } finally {
    router.restore();
  }
  for (const ok of ['example.org', 'plex.direct', 'lan', '/a.org/b.org/']) assert.ok(isRebindDomain(ok), ok);
  for (const bad of ['', '192.168.1.5', 'a b', '--conf-file=x', '*.org', '//', 'a/', "x';y", '/a.org/1.2.3.4/'])
    assert.ok(!isRebindDomain(bad), bad);
});
