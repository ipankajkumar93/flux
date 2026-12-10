import test from 'node:test';
import assert from 'node:assert/strict';
import {
  apRoleClass,
  classifyGatewayPortTopology,
  collectFleetSnapshot,
  computeByteRateMbps,
  dedupeRoamingClients,
  exportFleetDevicesCsv,
  exportFleetDevicesJson,
  resetFleetRateHistory,
  resolveClientVlanId,
  type ClientObservation
} from '../src/lib/fleet';
import { resetAllBeaconSessions, signInAllBeacons } from '../src/lib/beaconSession';
import { mockCall } from '../src/lib/mockUbus';
import { createMockRouter } from './helpers/mockRouter';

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

    // Tier 2: Batch sign in to all beacons
    await signInAllBeacons(['192.168.1.2', '192.168.1.3', '192.168.1.4', '192.168.1.5'], 'root', 'secret');
    const tier2 = await collectFleetSnapshot({ nowMs: 110_000 });
    assert.equal(tier2.unauthenticatedIps.length, 0);
    assert.ok(tier2.devices.some((d) => d.apIp === '192.168.1.2' && d.name === 'Studio Work Laptop'));
    assert.ok(tier2.devices.some((d) => d.apIp === '192.168.1.5' && d.name === 'Loft Smart TV'));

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
  assert.equal(apRoleClass(beacons, '192.168.1.1'), 'ap-gw');
  assert.equal(apRoleClass(beacons, '192.168.1.2'), 'ap-adopt');
  assert.equal(apRoleClass(beacons, '192.168.1.3'), 'ap-monitor');
  assert.equal(apRoleClass(beacons, 'offline'), '');
  assert.equal(apRoleClass(beacons, ''), '');
});
