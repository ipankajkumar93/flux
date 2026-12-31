import test from 'node:test';
import assert from 'node:assert/strict';
import {
  apRoleClass,
  nodeKindOf,
  classifyGatewayPortTopology,
  collectFleetSnapshot,
  computeByteRateMbps,
  dedupeRoamingClients,
  exportFleetDevicesCsv,
  exportFleetDevicesJson,
  fetchIsolatedBeaconClients,
  formatGatewayLabel,
  formatSelfRouterLabel,
  resetFleetRateHistory,
  resolveClientVlanId,
  type ClientObservation
} from '../src/lib/fleet';
import { resetAllBeaconSessions, setBeaconHttpAllowed, signInAllBeacons } from '../src/lib/beaconSession';
import { defaultUbusClient } from '../src/lib/ubus';
import { mockCall } from '../src/lib/mockUbus';
import { pickWirelessStatus } from '../src/lib/net';
import { createMockRouter } from './helpers/mockRouter';

/** One batch result as pickWirelessStatus reads it (failed entries here carry only part of an error). */
type BatchItem = Parameters<typeof pickWirelessStatus>[0][number];

test('dedupeRoamingClients prefers active Wi-Fi association & stronger RSSI over trunk echoes', () => {
  const obs: ClientObservation[] = [
    // Upstream Gateway saw client on bridge FDB uplink trunk
    {
      mac: 'AA:BB:CC:00:00:01',
      nodeIp: '192.168.1.1',
      nodeName: 'Gateway',
      isGateway: true,
      band: 'wired',
      signal: 4,
      portLabel: 'lan1',
      isWifiAssociated: false
    },
    // Beacon A saw weak association before roam
    {
      mac: 'AA:BB:CC:00:00:01',
      nodeIp: '192.168.1.2',
      nodeName: 'office-beacon',
      isGateway: false,
      band: '5',
      signal: 2,
      signalDbm: -74,
      ifname: 'phy0-ap0',
      isWifiAssociated: true
    },
    // Beacon B saw strong active association (+19 dBm better)
    {
      mac: 'AA:BB:CC:00:00:01',
      nodeIp: '192.168.1.5',
      nodeName: 'loft-ap',
      isGateway: false,
      band: '5',
      signal: 4,
      signalDbm: -55,
      ifname: 'phy0-ap0',
      isWifiAssociated: true
    }
  ];

  const winners = dedupeRoamingClients(obs);
  assert.equal(winners.size, 1);
  assert.equal(winners.get('AA:BB:CC:00:00:01')?.nodeIp, '192.168.1.5');
});

test('classifyGatewayPortTopology identifies uplink trunks, single-AP ports, and unmanaged switch ports', () => {
  const res = classifyGatewayPortTopology(
    [
      { ip: '192.168.1.2', mac: '02:11:22:33:44:02', port: 'lan1', backhaul: 'wired' },
      { ip: '192.168.1.3', mac: '02:11:22:33:44:03', port: 'lan1', backhaul: 'wired' },
      { ip: '192.168.1.4', mac: '02:11:22:33:44:04', port: 'lan3', backhaul: 'wired' },
      { ip: '192.168.1.5', mac: '02:11:22:33:44:05', port: '', backhaul: 'wireless' }
    ],
    [
      { mac: '02:11:22:33:44:02', dev: 'lan1', local: false },
      { mac: '02:11:22:33:44:03', dev: 'lan1', local: false }
    ]
  );

  assert.ok(res.uplinkPorts.has('lan1'));
  assert.ok(res.uplinkPorts.has('lan3'));
  assert.ok(res.unmanagedSwitchPorts.has('lan1'), 'lan1 hosting 2 beacons marks unmanaged switch');
  assert.equal(res.unmanagedSwitchPorts.has('lan3'), false);
});

test('resolveClientVlanId walks hostapd network -> bridge-vlan -> IP subnet -> fallback', () => {
  assert.equal(
    resolveClientVlanId({ ifname: 'phy0-ap0', ssid: 'Guest', ssidToNetwork: { Guest: 'lan.20' } }),
    '20'
  );
  assert.equal(
    resolveClientVlanId({
      port: 'lan2',
      bridgeVlans: [{ device: 'br-lan', vlan: '30', ports: ['lan2:u*', 'lan1:t'] }]
    }),
    '30'
  );
  assert.equal(
    resolveClientVlanId({
      ip: '192.168.50.42',
      ifaceSubnets: [{ iface: 'iot', ipaddr: '192.168.50.1', netmask: '255.255.255.0', vlan: '50' }]
    }),
    '50'
  );
  assert.equal(resolveClientVlanId({ ip: '192.168.1.100' }), '—');
});

test('computeByteRateMbps suppresses negative deltas across counter wraps/resets', () => {
  const first = computeByteRateMbps(undefined, 1_000_000, 2_000_000, 10_000);
  assert.equal(first.downMbps, null);
  assert.ok(first.nextSample);

  // 10s elapsed, +2.5 MB rx / +5 MB tx -> +2.0 Mbps up / +4.0 Mbps down
  const second = computeByteRateMbps(first.nextSample, 3_500_000, 7_000_000, 20_000);
  assert.equal(second.downMbps, 4);
  assert.equal(second.upMbps, 2);

  // Device restarted / counter wrapped smaller than previous -> null (never negative)
  const wrapped = computeByteRateMbps(second.nextSample, 120_000, 80_000, 30_000);
  assert.equal(wrapped.downMbps, null);
  assert.equal(wrapped.upMbps, null);
});

test('collectFleetSnapshot discovers Tier 1 Gateway + Tier 2 authenticated beacon clients and exports CSV/JSON', async () => {
  const router = createMockRouter({
    handlers: {
      'flux.mesh.status': (p) => mockCall('flux.mesh', 'status', p),
      'flux.mesh.nodes': (p) => mockCall('flux.mesh', 'nodes', p),
      'flux.ap.call': (p) => mockCall('flux.ap', 'call', p),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.clients.get': (p) => mockCall('flux.clients', 'get', p),
      'luci-rpc.getHostHints': (p) => mockCall('luci-rpc', 'getHostHints', p),
      'luci-rpc.getDHCPLeases': (p) => mockCall('luci-rpc', 'getDHCPLeases', p),
      'network.device.status': (p) => mockCall('network.device', 'status', p),
      'network.interface.dump': (p) => mockCall('network.interface', 'dump', p),
      'network.wireless.status': (p) => mockCall('network.wireless', 'status', p),
      'uci.get': (p) => mockCall('uci', 'get', p),
      'system.board': (p) => mockCall('system', 'board', p)
    }
  });
  resetAllBeaconSessions();
  resetFleetRateHistory();

  try {
    // Tier 1: Zero beacon logins
    const tier1 = await collectFleetSnapshot({ nowMs: 100_000 });
    assert.equal(tier1.beacons.length, 4);
    assert.equal(tier1.unauthenticatedIps.length, 4);

    // Tier 2: Batch sign in to all beacons (192.168.1.4 is HTTP-only in the mock: needs the opt-in)
    setBeaconHttpAllowed('192.168.1.4', true);
    await signInAllBeacons(['192.168.1.2', '192.168.1.3', '192.168.1.4', '192.168.1.5'], 'root', 'secret');
    const tier2 = await collectFleetSnapshot({ nowMs: 110_000 });
    assert.equal(tier2.unauthenticatedIps.length, 0);
    assert.ok(tier2.devices.some((d) => d.apIp === '192.168.1.2' && d.name === 'Studio Work Laptop'));
    assert.ok(tier2.devices.some((d) => d.apIp === '192.168.1.5' && d.name === 'Loft Smart TV'));
    // A Wi-Fi client the AP knows no IP for still belongs to that AP (hardware: it showed as Gateway · Wired).
    const visitor = tier2.devices.find((d) => d.mac === 'AA:BB:CC:11:22:03');
    assert.equal(visitor?.apIp, '192.168.1.2');
    assert.equal(visitor?.band, '5');
    // Limits: bridged devices stay on the Gateway; devices a router-mode Monitored AP routes go to it.
    assert.deepEqual(tier2.devices.find((d) => d.name === 'Studio Work Laptop')?.controlAt, { kind: 'self' });
    assert.deepEqual(tier2.devices.find((d) => d.name === 'Upstairs Tablet')?.controlAt, { kind: 'node', ip: '192.168.1.3' });

    // Overview's background poll: an AP's answer is used twice, then it is asked again (C-58).
    const asked = () => router.calls.filter((c) => c.object === 'flux.ap' && c.method === 'call').length;
    let before = asked();
    const reused = await collectFleetSnapshot({ nowMs: 115_000, beaconMaxAgeMs: 8_000 });
    assert.equal(asked(), before, 'no AP was asked');
    const facts = (s: typeof tier2) => ({
      devices: s.devices.map((d) => [d.mac, d.apIp, d.band, d.online, d.downMbps]).sort(),
      beacons: s.beacons.map((b) => [b.ip, b.name, b.model, b.clientCount, b.reachable]).sort()
    });
    assert.deepEqual(facts(reused), facts(tier2), 'nothing on the screen changes, rates included');
    before = asked();
    await collectFleetSnapshot({ nowMs: 120_000, beaconMaxAgeMs: 8_000 });
    assert.ok(asked() > before, 'too old: asked again');
    before = asked();
    await collectFleetSnapshot({ nowMs: 121_000 });
    assert.ok(asked() > before, 'Refresh and other screens always ask');

    const csv = exportFleetDevicesCsv(tier2.devices);
    assert.ok(csv.includes('AP / Node'));
    assert.ok(csv.includes('Studio Work Laptop'));
    const json = JSON.parse(exportFleetDevicesJson(tier2.devices));
    assert.ok(Array.isArray(json) && json.length === tier2.devices.length);
  } finally {
    resetAllBeaconSessions();
    resetFleetRateHistory();
    router.restore();
  }
});

test('collectFleetSnapshot keeps the row of a mesh router whose internet is still blocked, so it can be unblocked', async () => {
  const nodes = (mockCall('flux.mesh', 'nodes', {}) as { nodes: { ip: string; mac?: string; role?: string }[] }).nodes;
  const node = nodes.find((n) => n.ip === '192.168.1.2');
  assert.ok(node?.mac, 'the mock mesh has a beacon with a MAC');
  const mac = node.mac.toUpperCase();
  let enabled = '1';
  const router = createMockRouter({
    handlers: {
      'flux.mesh.status': (p) => mockCall('flux.mesh', 'status', p),
      'flux.mesh.nodes': (p) => mockCall('flux.mesh', 'nodes', p),
      'uci.get': (p) =>
        p?.config === 'firewall'
          ? { values: { b1: { '.type': 'rule', '.name': 'b1', name: 'Block: Attic', src_mac: mac, target: 'REJECT', enabled } } }
          : mockCall('uci', 'get', p)
    }
  });
  resetAllBeaconSessions();
  resetFleetRateHistory();
  try {
    const row = (await collectFleetSnapshot({ nowMs: 100_000 })).devices.find((d) => d.mac.toUpperCase() === mac);
    assert.equal(row?.blocked, true, 'blocked before it joined: still listed');
    assert.equal(row?.blockId, 'b1');
    assert.deepEqual(row?.controlAt, { kind: 'self' }, 'the Gateway holds the rule');
    enabled = '0';
    const after = await collectFleetSnapshot({ nowMs: 110_000 });
    assert.ok(!after.devices.some((d) => d.mac.toUpperCase() === mac), 'not blocked: mesh routers are not devices');
  } finally {
    resetAllBeaconSessions();
    resetFleetRateHistory();
    router.restore();
  }
});

test('10-beacon / 200-client fleet stress test dedupes cleanly', () => {
  const obs: ClientObservation[] = [];
  for (let i = 0; i < 200; i++) {
    const mac = `02:00:00:00:${Math.floor(i / 256).toString(16).padStart(2, '0')}:${(i % 256).toString(16).padStart(2, '0')}`.toUpperCase();
    const apIdx = (i % 10) + 2;
    obs.push({
      mac,
      nodeIp: '192.168.1.1',
      nodeName: 'Gateway',
      isGateway: true,
      band: 'wired',
      signal: 4,
      isWifiAssociated: false
    });
    obs.push({
      mac,
      nodeIp: `192.168.1.${apIdx}`,
      nodeName: `beacon-${apIdx}`,
      isGateway: false,
      band: '5',
      signal: 4,
      signalDbm: -50 - (i % 15),
      isWifiAssociated: true
    });
  }
  const winners = dedupeRoamingClients(obs);
  assert.equal(winners.size, 200);
  for (const w of winners.values()) assert.equal(w.isGateway, false);
});

test('apRoleClass maps Gateway, Adopted AP, Monitored AP, and Offline consistently', () => {
  const beacons = [
    { ip: '192.168.1.2', mode: 'adopt' as const },
    { ip: '192.168.1.3', mode: 'monitor' as const }
  ];
  // One badge style everywhere (Devices, drawer, Parental Controls, Beacons, Health, Software, Mesh).
  assert.equal(apRoleClass(beacons, '192.168.1.1'), 'node-badge node-gw');
  assert.equal(apRoleClass(beacons, '192.168.1.2'), 'node-badge node-adopt');
  assert.equal(apRoleClass(beacons, '192.168.1.3'), 'node-badge node-mon');
  assert.equal(apRoleClass(beacons, 'offline'), 'node-badge node-off');
  assert.equal(apRoleClass(beacons, ''), 'node-badge node-off');
  assert.equal(nodeKindOf('controller', 'monitor'), 'gw');
  assert.equal(nodeKindOf('gateway', 'gateway'), 'gw');
  assert.equal(nodeKindOf('adopt', 'adopt'), 'adopt');
  assert.equal(nodeKindOf('monitor', 'monitor'), 'mon');
  assert.equal(nodeKindOf('agent', 'monitor'), 'mon');
  assert.equal(nodeKindOf('standalone', ''), 'gw');
  assert.equal(formatGatewayLabel('gateway'), 'Gateway');
  assert.equal(formatGatewayLabel('Gateway'), 'Gateway');
  assert.equal(formatGatewayLabel(''), 'Gateway');
  assert.equal(formatGatewayLabel('OpenWrt'), 'Gateway (OpenWrt)');
  assert.equal(formatSelfRouterLabel('node1-adopted', 'agent'), 'node1-adopted');
  assert.equal(formatSelfRouterLabel('OpenWrt', 'controller'), 'Gateway (OpenWrt)');
  assert.equal(
    apRoleClass([], '192.168.1.2', { ip: '192.168.1.2', role: 'agent', mode: 'adopt', controllerIp: '192.168.1.1' }),
    'node-badge node-adopt'
  );
  assert.equal(
    apRoleClass([], '192.168.1.1', { ip: '192.168.1.2', role: 'agent', mode: 'adopt', controllerIp: '192.168.1.1' }),
    'node-badge node-gw'
  );
});

test('collectFleetSnapshot on an Adopted AP never labels itself Gateway and attributes Gateway-trunk wired clients upstream', async () => {
  const router = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', ipaddr: '192.168.1.2', netmask: '255.255.255.0' } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g' },
        default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home-5G' }
      }
    },
    handlers: {
      'system.board': () => ({ model: 'JioRouter AX6000', hostname: 'node1-adopted' }),
      'flux.mesh.status': () => ({ role: 'agent', mode: 'adopt', backhaul: 'wired', gateway_ip: '192.168.1.1' }),
      'flux.mesh.nodes': () => ({
        nodes: [
          { name: 'MainGw', ip: '192.168.1.1', mac: '02:11:22:33:44:01', port: 'lan1', role: 'controller', mode: 'adopt', online: true },
          { name: 'node1-adopted', ip: '192.168.1.2', mac: '02:11:22:33:44:02', port: '', role: 'agent', mode: 'adopt', online: true, self: true }
        ]
      }),
      'flux.clients.get': () => ({
        available: true,
        neighbors: [
          { ip: '192.168.1.222', mac: '80:CA:52:FD:54:6B', dev: 'br-lan', nud: 'reachable' },
          { ip: '192.168.1.50', mac: 'AA:BB:CC:DD:EE:01', dev: 'br-lan', nud: 'reachable' }
        ],
        fdb: [
          { mac: '02:11:22:33:44:01', dev: 'lan1', master: 'br-lan', local: false },
          { mac: '80:CA:52:FD:54:6B', dev: 'lan1', master: 'br-lan', local: false }
        ]
      }),
      'network.device.status': () => ({ lan1: { speed: '1000F' } }),
      'network.wireless.status': () => ({
        radio0: { up: true, config: { band: '5g' }, interfaces: [{ section: 'default_radio0', ifname: 'phy0-ap0', config: { mode: 'ap', network: ['lan'], ssid: 'Home-5G' } }] }
      }),
      'iwinfo.assoclist': (p) =>
        p.device === 'phy0-ap0'
          ? { results: [{ mac: 'AA:BB:CC:DD:EE:01', signal: -52 }] }
          : { results: [] },
      'hostapd.phy0-ap0.get_clients': () => ({
        freq: 5220,
        clients: { 'aa:bb:cc:dd:ee:01': { assoc: true, signal: -52 } }
      }),
      'luci-rpc.getHostHints': () => ({
        '80:CA:52:FD:54:6B': { name: 'laptop', ipaddrs: ['192.168.1.222'] },
        'AA:BB:CC:DD:EE:01': { name: 'phone', ipaddrs: ['192.168.1.50'] }
      })
    }
  });
  resetFleetRateHistory();
  try {
    const snap = await collectFleetSnapshot();
    assert.equal(snap.selfLabel, 'node1-adopted');
    assert.equal(snap.beacons.length, 0);
    const laptop = snap.devices.find((d) => d.ip === '192.168.1.222');
    const phone = snap.devices.find((d) => d.ip === '192.168.1.50');
    assert.equal(laptop, undefined, 'Adopted AP must strictly exclude upstream Gateway-trunk wired devices');
    assert.equal(phone?.apIp, '192.168.1.2');
    assert.equal(phone?.apName, 'node1-adopted');
  } finally {
    resetFleetRateHistory();
    router.restore();
  }

  // fetchIsolatedBeaconClients isolates Manage -> Clients from Gateway & upstream trunk wired echoes
  const isoRouter = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', ipaddr: '192.168.1.2', gateway: '192.168.1.1' } }
    },
    handlers: {
      'flux.mesh.nodes': () => ({
        nodes: [{ name: 'MainGw', ip: '192.168.1.1', mac: '02:11:22:33:44:01', role: 'controller' }]
      }),
      'network.device.status': () => ({ br_lan: { macaddr: '02:11:22:33:44:01' } }),
      'flux.clients.get': () => ({
        available: true,
        neighbors: [
          { ip: '192.168.1.1', mac: '02:11:22:33:44:01', dev: 'br-lan', nud: 'reachable' },
          { ip: '192.168.1.222', mac: '80:CA:52:FD:54:6B', dev: 'br-lan', nud: 'reachable' },
          { ip: '192.168.1.50', mac: 'AA:BB:CC:DD:EE:01', dev: 'br-lan', nud: 'reachable' }
        ],
        fdb: [
          { mac: '02:11:22:33:44:01', dev: 'lan1', master: 'br-lan', local: false },
          { mac: '80:CA:52:FD:54:6B', dev: 'lan1', master: 'br-lan', local: false },
          { mac: 'AA:BB:CC:DD:EE:01', dev: 'lan2', master: 'br-lan', local: false }
        ]
      }),
      'network.wireless.status': () => ({}),
      'luci-rpc.getHostHints': () => ({
        '02:11:22:33:44:01': { name: 'Gateway', ipaddrs: ['192.168.1.1'] },
        '80:CA:52:FD:54:6B': { name: 'GwLaptop', ipaddrs: ['192.168.1.222'] },
        'AA:BB:CC:DD:EE:01': { name: 'ApDesk', ipaddrs: ['192.168.1.50'] }
      }),
      'luci-rpc.getDHCPLeases': () => ({ dhcp_leases: [] })
    }
  });
  try {
    const isolated = await fetchIsolatedBeaconClients(defaultUbusClient, { gatewayIp: '192.168.1.1', excludeIps: ['192.168.1.1'] });
    assert.deepEqual(isolated.map((c) => c.ip), ['192.168.1.50']);
  } finally {
    isoRouter.restore();
  }
});

test('HW-105: Clients of an access point lists its Wi-Fi devices although it knows no address of them', async () => {
  const here = {
    'network.device.status': () => ({ 'br-lan': { macaddr: '02:11:22:33:44:01' } }),
    'flux.mesh.nodes': () => ({
      nodes: [
        { name: 'MainGw', ip: '192.168.1.1', mac: '02:11:22:33:44:01', role: 'controller' },
        { name: 'other-ap', ip: '192.168.1.3', mac: '02:11:22:33:44:03', role: 'agent' }
      ]
    }),
    'luci-rpc.getHostHints': () => ({
      'AA:BB:CC:DD:EE:01': { name: 'phone.lan', ipaddrs: ['192.168.1.51'] },
      'AA:BB:CC:DD:EE:02': { name: 'android-1234', ipaddrs: ['192.168.1.52'] },
      '02:11:22:33:44:05': { ipaddrs: ['192.168.1.3'] }
    })
  };
  const router = createMockRouter({
    uci: { dhcp: { h1: { '.type': 'host', name: "Mum's phone", mac: 'aa:bb:cc:dd:ee:02', ip: '192.168.1.52' } } },
    handlers: here
  });
  const station = { assoc: true, signal: -50 };
  const replies: Record<string, unknown> = {
    'network.device.status': { 'br-lan': { macaddr: '02:11:22:33:44:02' }, 'phy0-ap0': { macaddr: '02:11:22:33:44:02' } },
    'flux.clients.get': {
      available: true,
      neighbors: [{ ip: '192.168.1.1', mac: '02:11:22:33:44:01', dev: 'br-lan', nud: 'reachable' }],
      fdb: [{ mac: 'AA:BB:CC:DD:EE:01', dev: 'phy0-ap0', master: 'br-lan', local: false }]
    },
    'luci-rpc.getHostHints': {},
    'luci-rpc.getDHCPLeases': { dhcp_leases: [] },
    'uci.get': { values: { gateway: '192.168.1.1' } },
    'network.wireless.status': {
      radio0: { up: true, config: { band: '2g' }, interfaces: [{ ifname: 'phy0-ap0', config: { mode: 'ap', network: ['lan'] } }] }
    },
    'network.interface.dump': {
      interface: [{ interface: 'lan', device: 'br-lan', l3_device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.2', mask: 24 }] }]
    },
    'hostapd.phy0-ap0.get_clients': {
      freq: 2412,
      clients: {
        'aa:bb:cc:dd:ee:01': station,
        'aa:bb:cc:dd:ee:02': station,
        'aa:bb:cc:dd:ee:03': station,
        '02:11:22:33:44:03': station,
        '02:11:22:33:44:05': station
      }
    }
  };
  const ap = {
    callBatch: async (reqs: { object: string; method: string }[]) =>
      reqs.map((r) => {
        const data = replies[`${r.object}.${r.method}`];
        return data === undefined ? { ok: false, error: new Error('none') } : { ok: true, data };
      })
  } as unknown as typeof defaultUbusClient;
  try {
    const list = await fetchIsolatedBeaconClients(ap, { gatewayIp: '192.168.1.1', excludeIps: ['192.168.1.1', '192.168.1.3'] });
    const seen = Object.fromEntries(list.map((c) => [c.mac.slice(-2), [c.name, c.ip, c.ifname]]));
    assert.deepEqual(seen, {
      '01': ['phone', '192.168.1.51', 'phy0-ap0'],
      '02': ["Mum's phone", '192.168.1.52', 'phy0-ap0'],
      '03': ['AA:BB:CC:DD:EE:03', '', 'phy0-ap0']
    });
  } finally {
    router.restore();
  }
});

test('pickWirelessStatus falls back to luci-rpc when 25.12 netifd rejects network.wireless status', () => {
  const radios = { radio0: { up: true, interfaces: [{ ifname: 'phy0-ap0', config: { mode: 'ap' } }] } };
  // Hardware (25.12.6): /ubus network.wireless status -> result [2] (INVALID_ARGUMENT) on every call.
  // Replies are schema-checked (U-R3g), so compare what callers read rather than object identity.
  const ifnames = (r: ReturnType<typeof pickWirelessStatus>) => r.radio0?.interfaces.map((i) => i.ifname);
  const fromLuci = pickWirelessStatus([{ ok: false, error: 'Invalid argument' } as unknown as BatchItem, { ok: true, data: radios }]);
  assert.equal(fromLuci.radio0?.up, true);
  assert.deepEqual(ifnames(fromLuci), ['phy0-ap0']);
  assert.deepEqual(ifnames(pickWirelessStatus([{ ok: true, data: radios }, { ok: false } as unknown as BatchItem])), ['phy0-ap0']);
  assert.deepEqual(pickWirelessStatus([undefined, undefined]), {});
});

/** A Gateway with one access point on lan2 and three devices behind that cable: a phone on its Wi-Fi, two others. */
function gatewayWithAp(apWifi: unknown[] | undefined, signedIn: 'no' | 'answers' | 'silent' = 'no') {
  const at = (ip: string, mac: string) => ({ ip, mac, dev: 'br-lan', nud: 'reachable' });
  const behind = (mac: string, dev = 'lan2') => ({ mac, dev, master: 'br-lan', local: false });
  return createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', ipaddr: '192.168.1.1', netmask: '255.255.255.0' } },
      wireless: {}
    },
    handlers: {
      'system.board': () => ({ model: 'Router', hostname: 'Gateway' }),
      'flux.mesh.status': () => ({ role: 'controller', mode: 'adopt' }),
      'flux.mesh.nodes': () => ({
        nodes: [
          { name: 'Gateway', ip: '192.168.1.1', mac: '', port: '', role: 'controller', online: true, self: true },
          { name: 'Hall', ip: '192.168.1.2', mac: '02:11:22:33:44:02', port: 'lan2', role: 'agent', mode: 'adopt', backhaul: 'wired', online: true }
        ]
      }),
      'flux.clients.get': () => ({
        available: true,
        neighbors: [at('192.168.1.148', PHONE), at('192.168.1.60', TV), at('192.168.1.70', PC)],
        fdb: [behind('02:11:22:33:44:02'), behind(PHONE), behind(TV), behind(PC, 'lan1')],
        ...(apWifi ? { ap_wifi: apWifi } : {})
      }),
      'network.device.status': () => ({ lan1: { speed: '1000F' }, lan2: { speed: '1000F' } }),
      'network.wireless.status': () => ({
        radio0: { up: true, config: { band: '2g' }, interfaces: [{ section: 'a', ifname: 'phy0-ap0', config: { mode: 'ap', network: ['lan'], ssid: 'Home' } }] }
      }),
      'iwinfo.assoclist': () => ({ results: [] }),
      'hostapd.phy0-ap0.get_clients': () => ({ freq: 2412, clients: {} }),
      'flux.ap.call': (p) => {
        const req = p.request as { id: number; params: [string, string, string] } | { id: number; params: [string, string, string] }[];
        const one = (r: { id: number; params: [string, string, string] }) => {
          const [, obj] = r.params;
          if (obj === 'session') return { jsonrpc: '2.0', id: r.id, result: [0, { ubus_rpc_session: 'a'.repeat(32), expires: 300 }] };
          if (signedIn === 'silent') return { jsonrpc: '2.0', id: r.id, result: [4] };
          return { ...(mockCall('flux.ap', 'call', { ...p, request: r }) as { response: object }).response };
        };
        return { ok: true, scheme: 'https', tls: true, status: 200, response: Array.isArray(req) ? req.map(one) : one(req) };
      }
    }
  });
}
const PHONE = '52:E3:31:00:00:01';
const TV = '52:E3:31:00:00:02';
const PC = '52:E3:31:00:00:03';
const heard = (mac: string, signal: number, freq = 2412, ap = '192.168.1.2') => ({ mac, ap, freq, signal });

test('a phone on the Wi-Fi of an access point is never "Wired" on the Gateway, signed in there or not', async () => {
  const router = gatewayWithAp([heard(PHONE, -64)]);
  resetAllBeaconSessions();
  resetFleetRateHistory();
  try {
    const snap = await collectFleetSnapshot();
    const by = (mac: string) => snap.devices.find((d) => d.mac === mac);
    const phone = by(PHONE);
    assert.equal(phone?.band, '24');
    assert.equal(phone?.signalDbm, -64);
    assert.equal(phone?.signal, 3);
    assert.equal(phone?.apIp, '192.168.1.2');
    assert.equal(phone?.apName, 'Hall');
    assert.equal(by(TV)?.band, '?', 'behind an access point that is not signed in, nobody can say how');
    assert.equal(by(PC)?.band, 'wired', 'on a port of the Gateway itself');
    assert.equal(by(PC)?.apIp, '192.168.1.1');
    assert.equal(snap.beacons[0]?.clientCount, 2);
  } finally {
    resetFleetRateHistory();
    router.restore();
  }
});

test('without the roaming service, devices behind an access point that is not signed in read "Unknown"', async () => {
  const router = gatewayWithAp(undefined);
  resetAllBeaconSessions();
  resetFleetRateHistory();
  try {
    const snap = await collectFleetSnapshot();
    assert.equal(snap.devices.find((d) => d.mac === PHONE)?.band, '?');
    assert.equal(snap.devices.find((d) => d.mac === PC)?.band, 'wired');
    assert.match(exportFleetDevicesCsv(snap.devices), /Unknown/);
  } finally {
    resetFleetRateHistory();
    router.restore();
  }
});
