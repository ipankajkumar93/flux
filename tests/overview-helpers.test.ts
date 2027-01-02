// Overview (NetworkMap) helpers split out in U-R5c: pure view logic and the three data loads.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_TELEMETRY,
  TOPO,
  activeDnsServers,
  beaconBackhaulText,
  beaconLinkText,
  clientLabelForMac,
  devX,
  devY,
  deviceBadges,
  filterClients,
  fleetApMap,
  fleetView,
  hubX,
  ipWithMask,
  meterTone,
  mergeFleetClients,
  signalBars,
  speedTestAgo,
  stepIndex,
  topoHeight,
  topologyClients,
  topologyHubs
} from '../src/lib/overview';
import { subnetParts } from '../src/lib/validate';
import { POLL_MS } from '../src/lib/defaults';
import type { FleetSnapshotOptions } from '../src/lib/fleet';
import { fetchOverview, overviewDeps, type OverviewPrev } from '../src/lib/overviewLoad';
import type { Client } from '../src/lib/clients';
import type { FleetSnapshot } from '../src/lib/fleet';
import type { LimitMaps } from '../src/lib/fleetControls';

const client = (mac: string, name: string, band: Client['band'] = '5', ip = '192.168.1.10'): Client => ({
  id: mac,
  mac,
  name,
  ip,
  kind: 'd-phone' as Client['kind'],
  band,
  signal: 3
});

type Dev = FleetSnapshot['devices'][number];
const dev = (mac: string, over: Partial<Dev> = {}): Dev =>
  ({
    mac,
    name: `dev-${mac}`,
    ip: '192.168.1.50',
    online: true,
    band: 'wired',
    signal: 0,
    kind: 'd-laptop',
    apIp: '192.168.1.1',
    apName: 'gw',
    vlanId: '',
    portLabel: '',
    linkSpeedMbps: null,
    ...over
  }) as Dev;

function snap(over: Partial<FleetSnapshot> = {}): FleetSnapshot {
  return {
    gatewayIp: '192.168.1.1',
    gatewayName: 'gw',
    selfLabel: 'Gateway (gw)',
    gatewayModel: '',
    gatewayProfileRev: '',
    meshRole: 'controller',
    meshMode: 'adopt',
    controllerIp: '',
    controllerLabel: '',
    beacons: [],
    devices: [],
    hasUnauthenticatedBeacons: false,
    ...over
  } as FleetSnapshot;
}

test('speedTestAgo and meterTone', () => {
  const now = 1_000_000_000_000;
  const s = now / 1000;
  assert.equal(speedTestAgo(0, now), '');
  assert.equal(speedTestAgo(Number.NaN, now), '');
  assert.equal(speedTestAgo(s - 30, now), 'just now');
  assert.equal(speedTestAgo(s + 99, now), 'just now', 'a clock ahead is never negative');
  assert.equal(speedTestAgo(s - 120, now), '2m ago');
  assert.equal(speedTestAgo(s - 7200, now), '2h ago');
  assert.equal(speedTestAgo(s - 3 * 86400, now), '3d ago');
  assert.equal(meterTone(null), 'ok');
  assert.equal(meterTone(74), 'ok');
  assert.equal(meterTone(75), 'warn');
  assert.equal(meterTone(90), 'crit');
});

test('clientLabelForMac and activeDnsServers', () => {
  const cs = [client('AA', 'Phone'), client('BB', '192.168.1.11', '5', '192.168.1.11'), client('CC', 'CC', '5', '')];
  assert.equal(clientLabelForMac(cs, 'AA'), 'AA · Phone (192.168.1.10)');
  assert.equal(clientLabelForMac(cs, 'BB'), 'BB · 192.168.1.11', 'name equal to the IP is not repeated');
  assert.equal(clientLabelForMac(cs, 'CC'), 'CC', 'no IP and name = MAC');
  assert.equal(clientLabelForMac(cs, 'ZZ'), 'ZZ');
  assert.deepEqual(activeDnsServers(null, [' 1.1.1.1 ', '']), ['1.1.1.1']);
  assert.deepEqual(
    activeDnsServers({ servers: ['9.9.9.9', '/lan/10.0.0.1'], noresolv: false }, ['1.1.1.1', '9.9.9.9']),
    ['9.9.9.9', '1.1.1.1']
  );
  assert.deepEqual(activeDnsServers({ servers: ['9.9.9.9'], noresolv: true }, ['1.1.1.1']), ['9.9.9.9']);
});

test('mergeFleetClients: an AP keeps only its own online devices; a Gateway gains unknown online ones', () => {
  const own = [client('AA:01', 'zeta')];
  const s = snap({
    meshRole: 'agent',
    gatewayIp: '192.168.1.2',
    devices: [
      dev('bb:02', { apIp: '192.168.1.2', name: 'beta' }),
      dev('cc:03', { apIp: '192.168.1.9' }),
      dev('dd:04', { apIp: '192.168.1.2', online: false })
    ]
  });
  const ap = mergeFleetClients(own, s);
  assert.deepEqual(
    ap.map((c) => c.mac),
    ['BB:02']
  );
  assert.equal(ap[0]?.id, 'BB:02');

  const gw = mergeFleetClients(
    own,
    snap({ devices: [dev('aa:01'), dev('ee:05', { name: 'alpha' }), dev('ff:06', { online: false })] })
  );
  assert.deepEqual(
    gw.map((c) => c.name),
    ['alpha', 'zeta'],
    'known MAC (any case) not duplicated, offline left out, sorted by name'
  );
  assert.equal(own.length, 1, 'input not mutated');
});

test('fleetApMap, filterClients and deviceBadges', () => {
  const s = snap({
    devices: [
      dev('aa:01', { apIp: '', vlanId: '20', portLabel: 'lan2', linkSpeedMbps: 1000 }),
      dev('bb:02', { apIp: '192.168.1.3', apName: 'old-name' }),
      dev('cc:03', { apIp: '192.168.1.3', apName: 'last-seen', online: false })
    ]
  });
  const m = fleetApMap(s, 'Gateway (gw)', (ip, fb) => (ip === '192.168.1.3' ? 'office' : fb));
  assert.deepEqual(m['AA:01'], {
    apName: 'Gateway (gw)',
    apIp: '192.168.1.1',
    vlanId: '20',
    portLabel: 'lan2',
    linkSpeedMbps: 1000
  });
  assert.equal(m['BB:02']?.apName, 'office', 'live name from the shared store');
  assert.equal(m['CC:03']?.apName, 'last-seen', 'offline keeps the last AP name');
  assert.equal(m['BB:02']?.vlanId, '—');
  assert.deepEqual(
    fleetApMap(null, 'x', (_, f) => f),
    {}
  );

  const cs = [client('AA:01', 'Phone', '5', '10.0.0.5'), client('BB:02', 'TV')];
  const apName = (mac: string) => (mac === 'BB:02' ? 'office' : 'Gateway');
  assert.equal(filterClients(cs, '  ', apName), cs);
  assert.deepEqual(
    filterClients(cs, 'PHO', apName).map((c) => c.mac),
    ['AA:01']
  );
  assert.deepEqual(
    filterClients(cs, '10.0.0', apName).map((c) => c.mac),
    ['AA:01']
  );
  assert.deepEqual(
    filterClients(cs, 'bb:0', apName).map((c) => c.mac),
    ['BB:02']
  );
  assert.deepEqual(
    filterClients(cs, 'offi', apName).map((c) => c.mac),
    ['BB:02'],
    'matches the AP name'
  );

  const limits: LimitMaps = { blockedByMac: { 'AA:01': true }, parentalByMac: {}, bwByMac: {} };
  assert.ok(deviceBadges(limits, 'aa:01').length > 0, 'lookup is case-insensitive');
  assert.deepEqual(deviceBadges(limits, 'BB:02'), []);
});

test('fleetView: names from the store, port pages start with this router', () => {
  const s = snap({
    beacons: [
      { ip: '192.168.1.3', name: 'old', mode: 'adopt' },
      { ip: '', name: 'no-ip', mode: 'monitor' },
      { ip: '192.168.1.4', name: '', mode: 'monitor' }
    ] as FleetSnapshot['beacons']
  });
  const v = fleetView(s, (ip, fb) => (ip === '192.168.1.3' ? 'office' : fb));
  assert.equal(v.beacons[0]?.name, 'office');
  assert.equal(v.gatewayIp, '192.168.1.1');
  assert.equal(v.gatewayApLabel, 'Gateway (gw)', 'no store name: snapshot label');
  assert.deepEqual(
    v.portPages.map((p) => [p.ip, p.name, p.self]),
    [
      ['192.168.1.1', 'Gateway (gw)', true],
      ['192.168.1.3', 'office', false],
      ['192.168.1.4', '192.168.1.4', false]
    ],
    'a node without an address gets no page; a nameless one shows its IP'
  );
  assert.notEqual(v.roleCls('192.168.1.3'), v.roleCls('192.168.1.4'), 'Adopted and Monitored badges differ');
  const empty = fleetView(null, (_, f) => f);
  assert.equal(empty.gatewayApLabel, 'Gateway');
  assert.deepEqual(
    empty.portPages.map((p) => p.self),
    [true]
  );
  assert.equal(
    fleetView(s, (ip) => (ip === '192.168.1.1' ? 'flux-demo' : '')).gatewayApLabel.includes('flux-demo'),
    true
  );
});

test('pager and topology geometry', () => {
  assert.equal(stepIndex(0, -1, 3), 2, 'wraps backwards');
  assert.equal(stepIndex(2, 1, 3), 0, 'wraps forwards');
  assert.equal(stepIndex(1, 1, 3), 2);
  assert.equal(hubX(0, 1), TOPO.RX, 'a single hub is centred');
  assert.equal(hubX(0, 3), TOPO.RX - TOPO.HUB_SPREAD / 2);
  assert.equal(hubX(2, 3), TOPO.RX + TOPO.HUB_SPREAD / 2);
  assert.equal(devX(8, 9), TOPO.RX, 'a lone device on the second row is centred');
  assert.equal(devY(0, 100), TOPO.Y + TOPO.DEV_TOP);
  assert.equal(devY(8, 100), TOPO.Y + TOPO.DEV_TOP + 100);
  assert.equal(topoHeight(null, 0), TOPO.Y + 70);
  assert.equal(topoHeight('5', 8), TOPO.Y + 70 + TOPO.DEV_TOP - 5);
  assert.equal(topoHeight('5', 9), TOPO.Y + 70 + TOPO.DEV_TOP - 5 + 100);
  assert.equal(topoHeight('beacons', 9), TOPO.Y + 70 + TOPO.DEV_TOP - 5 + 114);
  assert.deepEqual(signalBars(2), [true, true, false, false]);
  const names = { '5': '5 GHz', '24': '2.4 GHz', '6': '6 GHz', wired: 'Wired', '?': 'Other' } as const;
  const hubs = topologyHubs(
    [client('a', 'a', 'wired'), client('b', 'b', '24'), client('c', 'c', '24')],
    2,
    names,
    names
  );
  assert.deepEqual(
    hubs.map((h) => [h.key, h.count]),
    [
      ['24', 2],
      ['wired', 1],
      ['beacons', 2]
    ],
    'fixed band order, empty bands left out, Beacons last'
  );
  assert.deepEqual(topologyHubs([], 0, names, names), []);
});

test('topologyClients: keeps only this router’s own clients (AP clients live under Beacons)', () => {
  const gwClient = client('AA:01', 'on-gw-24', '24');
  const apVia = { ...client('BB:02', 'on-ap-via', '24'), viaAp: '192.168.1.2' };
  const apSnap = client('CC:03', 'on-ap-snap', '24');
  const roamedToGw = { ...client('DD:04', 'back-on-gw', '24'), viaAp: '192.168.1.2' };
  const v = fleetView(
    snap({
      gatewayIp: '192.168.1.1',
      devices: [
        dev('aa:01', { apIp: '192.168.1.1' }),
        dev('bb:02', { apIp: '192.168.1.2' }),
        dev('cc:03', { apIp: '192.168.1.2' }),
        dev('dd:04', { apIp: '192.168.1.1' })
      ]
    }),
    (_, fb) => fb
  );
  assert.deepEqual(
    topologyClients([gwClient, apVia, apSnap, roamedToGw], v).map((c) => c.mac),
    ['AA:01', 'DD:04']
  );
  assert.deepEqual(
    topologyClients([gwClient, apVia], { gatewayIp: '', apByMac: {} }).map((c) => c.mac),
    ['AA:01'],
    'without a fleet snapshot, viaAp clients are still excluded from the Gateway hubs'
  );
});

test('node link texts and WAN address formatting', () => {
  const fmt = (m: number | null) => (m ? `${m} Mbps` : '');
  assert.equal(beaconLinkText({ backhaul: 'wireless', signal: -60, linkSpeedMbps: null }, fmt), 'Wireless (-60 dBm)');
  assert.equal(beaconLinkText({ backhaul: 'wireless', signal: null, linkSpeedMbps: null }, fmt), 'Wireless');
  assert.equal(beaconLinkText({ backhaul: 'wired', signal: null, linkSpeedMbps: null }, fmt), 'Wired');
  assert.equal(beaconLinkText({ backhaul: 'wired', signal: null, linkSpeedMbps: 1000 }, fmt), '1000 Mbps');
  assert.equal(
    beaconBackhaulText({ backhaul: 'wired', signal: null, port: 'lan3', linkSpeedMbps: 1000 }, fmt),
    'Wired · lan3 (1000 Mbps)'
  );
  assert.equal(beaconBackhaulText({ backhaul: 'wired', signal: null, port: '', linkSpeedMbps: null }, fmt), 'Wired');
  assert.equal(ipWithMask('10.0.0.2', 24), '10.0.0.2/24');
  assert.equal(ipWithMask('10.0.0.2', undefined), '10.0.0.2');
  assert.equal(ipWithMask(null, 24), '—');
});

// ---- fetchOverview: which sources each load reads, and its fallbacks ----
function fakeDeps(over: Partial<Record<keyof typeof overviewDeps, unknown>> = {}) {
  const calls: string[] = [];
  const fleetArgs: unknown[] = [];
  const ok =
    <T>(name: string, v: T) =>
    () => {
      calls.push(name);
      return Promise.resolve(v);
    };
  const deps = {
    getBoard: ok('board', { model: 'M', hostname: 'h', firmware: 'f' }),
    getSysInfo: ok('sys', { uptimeSec: 1 }),
    getWan: ok('wan', {
      up: true,
      proto: 'dhcp',
      device: 'eth1',
      ipv4: '10.0.0.2',
      gateway: null,
      dns: [],
      uptimeSec: 1
    }),
    getClients: ok('clients', []),
    getHardwareTelemetry: ok('hw', { ports: [{ name: 'lan1' }], conntrackCount: 1, conntrackMax: 2, tempC: null }),
    loadWireless: ok('wireless', [{ id: 'radio0' }]),
    loadDnsAndRecords: ok('dns', { dns: { servers: ['9.9.9.9'] } }),
    loadLimitMaps: (gw: string) => {
      calls.push(`limits:${gw}`);
      return Promise.resolve({ blockedByMac: {}, parentalByMac: {}, bwByMac: {} });
    },
    monitorStatus: ok('monitor', {
      available: true,
      events: [{ ts: 10, iface: 'wan', action: 'down', ip: '', duration_sec: 5 }],
      results: [{ ts: 20, backend: 'http', server: 's', downMbps: 100, upMbps: 10, pingMs: 5 }]
    }),
    collectFleetSnapshot: (opts?: FleetSnapshotOptions) => {
      const { client, ...rest } = opts ?? {};
      assert.ok(client, 'reads through the client of this refresh');
      fleetArgs.push(rest);
      return Promise.resolve(snap());
    },
    ...over
  } as unknown as typeof overviewDeps;
  return { deps, calls, fleetArgs };
}

const prev: OverviewPrev = {
  board: { model: 'prev', hostname: 'p', firmware: '' },
  hw: { ...EMPTY_TELEMETRY, tempC: 40 },
  radios: [],
  fleet: snap({ gatewayIp: '192.168.1.9' })
};
const fail = () => Promise.reject(new Error('boom'));

test('fetchOverview initial: everything incl. radios and Monitor; board must answer', async () => {
  const { deps, calls, fleetArgs } = fakeDeps();
  const d = await fetchOverview('initial', prev, false, deps);
  assert.ok(calls.includes('wireless') && calls.includes('monitor') && calls.includes('board'));
  assert.ok(calls.includes('limits:192.168.1.9'), 'limits for the last known fleet');
  assert.deepEqual(fleetArgs, [{}], 'plain fleet snapshot');
  assert.equal(d.radios?.length, 1);
  assert.deepEqual(d.dnsCfg, { servers: ['9.9.9.9'] });
  assert.equal(d.monitor?.events.length, 1);
  assert.equal(d.monitor?.latestSpeedTest?.ts, 20);

  await assert.rejects(fetchOverview('initial', prev, false, fakeDeps({ getBoard: fail }).deps), /boom/);
  const soft = await fetchOverview(
    'initial',
    prev,
    false,
    fakeDeps({
      getHardwareTelemetry: fail,
      loadWireless: fail,
      monitorStatus: fail,
      collectFleetSnapshot: fail,
      loadDnsAndRecords: fail
    }).deps
  );
  assert.deepEqual(soft.hw, EMPTY_TELEMETRY);
  assert.deepEqual(soft.radios, []);
  assert.equal(soft.monitor, null);
  assert.equal(soft.fleet, null);
  assert.equal(soft.dnsCfg, null);
  const noMon = await fetchOverview(
    'initial',
    prev,
    false,
    fakeDeps({ monitorStatus: () => Promise.resolve({ available: false }) }).deps
  );
  assert.equal(noMon.monitor, null, 'Monitor not installed: keep what the page has');
  await assert.rejects(fetchOverview('initial', prev, false, fakeDeps({ getWan: fail }).deps), /boom/);
});

test('fetchOverview poll: board and every node only on a full scan; last good values on error', async () => {
  const light = fakeDeps();
  const d = await fetchOverview('poll', prev, false, light.deps);
  assert.ok(!light.calls.includes('board') && !light.calls.includes('wireless') && !light.calls.includes('monitor'));
  assert.equal(d.board, prev.board);
  assert.equal(d.radios, null, 'radios kept');
  assert.deepEqual(light.fleetArgs, [{ refreshNodes: false, beaconMaxAgeMs: POLL_MS.beaconAnswer }]);

  const full = fakeDeps({
    getBoard: fail,
    getHardwareTelemetry: fail,
    collectFleetSnapshot: fail,
    loadLimitMaps: fail
  });
  const f = await fetchOverview('poll', prev, true, full.deps);
  assert.equal(f.board, prev.board, 'board error: last good');
  assert.equal(f.hw, prev.hw);
  assert.equal(f.fleet, prev.fleet, 'fleet error: last good');
  assert.equal(f.limits, null, 'limits error: keep last good');
  const scan = fakeDeps();
  await fetchOverview('poll', prev, true, scan.deps);
  assert.ok(scan.calls.includes('board'));
  assert.deepEqual(scan.fleetArgs, [{ refreshNodes: true, beaconMaxAgeMs: POLL_MS.beaconAnswer }]);
});

test('fetchOverview manual: re-reads everything incl. every node; fleet error is not masked', async () => {
  const m = fakeDeps();
  const d = await fetchOverview('manual', prev, false, m.deps);
  assert.ok(m.calls.includes('board') && m.calls.includes('wireless') && !m.calls.includes('monitor'));
  assert.deepEqual(m.fleetArgs, [{ refreshNodes: true }]);
  assert.equal(d.radios?.length, 1);
  const e = await fetchOverview(
    'manual',
    prev,
    false,
    fakeDeps({ loadWireless: fail, collectFleetSnapshot: fail, getBoard: fail }).deps
  );
  assert.equal(e.radios, prev.radios);
  assert.equal(e.board, prev.board);
  assert.equal(e.fleet, null);
  await assert.rejects(fetchOverview('manual', prev, false, fakeDeps({ getSysInfo: fail }).deps), /boom/);
});

test('detailTitle: router, internet, beacon (name or fallback), device', async () => {
  const { detailTitle } = await import('../src/lib/overview');
  assert.equal(detailTitle('router', null), 'This Router');
  assert.equal(detailTitle('internet', 'x'), 'Internet');
  assert.equal(detailTitle('beacon:10.0.0.2', 'Hall AP'), 'Hall AP');
  assert.equal(detailTitle('beacon:10.0.0.2', ''), 'Beacon');
  assert.equal(detailTitle('aa:bb', null), 'Device');
});

test('devLinks: many devices under one hub get a trunk + rail + one drop per device (user report: 7 x 5 GHz lines too close)', async () => {
  const { devLinks } = await import('../src/lib/overview');
  const hx = hubX(0, 4);
  const pts = Array.from({ length: 7 }, (_, i) => ({ x: devX(i, 7), y: devY(i, 100) }));
  const paths = devLinks(hx, pts);
  const rail = TOPO.Y + 58 + TOPO.RAIL_DROP;
  paths.forEach((d, i) => {
    assert.ok(d.startsWith(`M${hx},${TOPO.Y + 58} `), 'starts under the hub');
    assert.ok(d.includes(`Q${pts[i]!.x},${rail} `), 'turns down at the device x on the shared rail');
    assert.ok(d.endsWith(` V${pts[i]!.y - 24}`), 'drops straight onto the device');
  });
  // drops are as far apart as the devices themselves (no bunching however many there are)
  for (let i = 1; i < pts.length; i++) assert.ok(pts[i]!.x - pts[i - 1]!.x >= 90);
  assert.equal(
    devLinks(400, [{ x: 400, y: 600 }])[0],
    `M400,${TOPO.Y + 58} V576`,
    'device under the hub: straight line'
  );
  const near = devLinks(400, [{ x: 410, y: 600 }])[0]!;
  assert.match(near, / Q400,\d+ 405,/, 'corner radius shrinks for a device close to the hub');
  assert.deepEqual(devLinks(hx, []), []);
});

test('This Router: network and range as two texts', () => {
  assert.deepEqual(subnetParts('192.168.0.210', 24), { net: '192.168.0.0/24', range: '192.168.0.1 – 192.168.0.254' });
  assert.deepEqual(subnetParts('10.1.2.3', 32), { net: '10.1.2.3/32', range: '10.1.2.3 – 10.1.2.3' });
  assert.equal(subnetParts('192.168.0.210', undefined).net, '192.168.0.0/24');
  for (const bad of [null, undefined, '', 'fe80::1']) assert.deepEqual(subnetParts(bad, 24), { net: '', range: '' });
});
