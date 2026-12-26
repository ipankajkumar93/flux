import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import {
  classifyIp, controlGate, internetRule, parseAddressing, resolveControlTarget, targetOwner, upstreamZone,
  withExistingOwner
} from '../src/lib/controlPlacement';
import {
  changeLimits, clientForAp, deviceGate, limitMaps, limitedDeviceCount, limitsAt, mergedLimits, ownersOf,
  type FleetControls, type RouterControls
} from '../src/lib/fleetControls';
import { loadParental, pauseDevice, type ParentalRule } from '../src/lib/parental';
import { setBlocked } from '../src/lib/devices';
import { defaultUbusClient } from '../src/lib/ubus';

// Shapes recorded from the two test routers (OpenWrt 25.12.6, 2026-12-12): the Gateway reaches the
// internet over `wwan` and serves lan/guest/iot; the access-point node holds its default route on `lan`.
const GATEWAY_DUMP = {
  interface: [
    { interface: 'guest', up: true, 'ipv4-address': [{ address: '192.168.3.1', mask: 24 }], route: [] },
    { interface: 'iot', up: true, 'ipv4-address': [{ address: '192.168.4.1', mask: 24 }], route: [] },
    { interface: 'lan', up: true, 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], route: [] },
    { interface: 'loopback', up: true, 'ipv4-address': [{ address: '127.0.0.1', mask: 8 }], route: [] },
    { interface: 'wan', up: false, 'ipv4-address': [], route: [] },
    { interface: 'wwan', up: true, 'ipv4-address': [{ address: '192.168.0.149', mask: 24 }], route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.0.1' }] }
  ]
};
const AP_NODE_DUMP = {
  interface: [
    { interface: 'lan', up: true, 'ipv4-address': [{ address: '192.168.1.2', mask: 24 }], route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.1.1' }] },
    { interface: 'wwan', up: false, 'ipv4-address': [], route: [] }
  ]
};
// The same node running its own routed network (router-mode Monitored AP).
const ROUTED_NODE_DUMP = {
  interface: [...AP_NODE_DUMP.interface, { interface: 'pctest', up: true, 'ipv4-address': [{ address: '10.77.0.1', mask: 24 }], route: [] }]
};
const GATEWAY_FIREWALL = {
  z0: { '.type': 'zone', name: 'lan', network: 'lan' },
  z1: { '.type': 'zone', name: 'wan', network: ['wan', 'wan6', 'wwan'], masq: '1' },
  z2: { '.type': 'zone', name: 'guest', network: ['guest'] }
};
const NODE_FIREWALL = {
  z0: { '.type': 'zone', name: 'lan', network: 'lan' },
  z1: { '.type': 'zone', name: 'wan', network: 'wan wan6 wwan', masq: '1' }
};

test('controlPlacement reads routes into local vs upstream networks', () => {
  const gw = parseAddressing(GATEWAY_DUMP);
  assert.deepEqual(gw.upstream, ['wwan']);
  assert.equal(gw.subnets.some((s) => s.iface === 'loopback'), false);
  assert.equal(classifyIp('192.168.1.50', gw), 'local');
  assert.equal(classifyIp('192.168.3.20', gw), 'local', 'Guest Wi-Fi is forwarded by the Gateway');
  assert.equal(classifyIp('192.168.0.77', gw), 'upstream');
  assert.equal(classifyIp('10.77.0.5', gw), 'unknown', 'a node-routed subnet is invisible to the Gateway');
  assert.equal(classifyIp('', gw), 'unknown');

  const node = parseAddressing(AP_NODE_DUMP);
  assert.deepEqual(node.upstream, ['lan']);
  assert.equal(classifyIp('192.168.1.50', node), 'upstream', 'bridged clients are forwarded by the Gateway');
  assert.equal(classifyIp('10.77.0.5', parseAddressing(ROUTED_NODE_DUMP)), 'local');
  assert.deepEqual(parseAddressing(null), { subnets: [], upstream: [] });
  assert.deepEqual(parseAddressing({ interface: [{ interface: 'x', 'ipv4-address': [{ address: 'bad', mask: 99 }] }] }).subnets, []);
});

test('controlPlacement picks the upstream firewall zone and builds an any-zone reject rule', () => {
  assert.equal(upstreamZone(GATEWAY_FIREWALL, ['wwan']), 'wan');
  assert.equal(upstreamZone(NODE_FIREWALL, ['lan']), 'lan');
  assert.equal(upstreamZone({}, []), 'wan');
  assert.deepEqual(internetRule('Block: Kid', 'aa:bb:cc:dd:ee:ff', 'lan'), {
    name: 'Block: Kid', src: '*', dest: 'lan', src_mac: 'AA:BB:CC:DD:EE:FF', proto: 'all', target: 'REJECT', enabled: '1'
  });
});

test('controlPlacement sends each device to the router that forwards it', () => {
  const gw = parseAddressing(GATEWAY_DUMP);
  const base = { selfIp: '192.168.1.1', isAgent: false, controllerIp: '', self: gw };
  // Gateway Wi-Fi, an Adopted AP or a bridged Monitored AP: the Gateway sees the device's MAC.
  assert.deepEqual(resolveControlTarget({ ...base, deviceIp: '192.168.1.60', apIp: '192.168.1.1' }), { kind: 'self' });
  assert.deepEqual(resolveControlTarget({ ...base, deviceIp: '192.168.1.61', apIp: '192.168.1.2' }), { kind: 'self' });
  // Router-mode Monitored AP: only that AP can tell the device apart.
  assert.deepEqual(resolveControlTarget({ ...base, deviceIp: '10.77.0.5', apIp: '192.168.1.2' }), { kind: 'node', ip: '192.168.1.2' });
  // Offline or unknown: keep the Gateway (previous behaviour).
  assert.deepEqual(resolveControlTarget({ ...base, deviceIp: '', apIp: 'offline' }), { kind: 'self' });
  assert.deepEqual(resolveControlTarget({ ...base, self: null, deviceIp: '10.77.0.5', apIp: '192.168.1.2' }), { kind: 'node', ip: '192.168.1.2' });

  // Viewed on the AP itself.
  const agent = { selfIp: '192.168.1.2', isAgent: true, controllerIp: '192.168.1.1', apIp: '192.168.1.2' };
  assert.deepEqual(resolveControlTarget({ ...agent, self: parseAddressing(AP_NODE_DUMP), deviceIp: '192.168.1.61' }), { kind: 'upstream', ip: '192.168.1.1' });
  assert.deepEqual(resolveControlTarget({ ...agent, self: parseAddressing(ROUTED_NODE_DUMP), deviceIp: '10.77.0.5' }), { kind: 'self' });

  assert.equal(targetOwner({ kind: 'self' }, '192.168.1.1'), '192.168.1.1');
  assert.equal(targetOwner({ kind: 'node', ip: '192.168.1.2' }, '192.168.1.1'), '192.168.1.2');
});

test('controlPlacement keeps an offline device managed where its limits already are', () => {
  const self = { kind: 'self' } as const;
  assert.deepEqual(withExistingOwner(self, false, ['192.168.1.2'], '192.168.1.1'), { kind: 'node', ip: '192.168.1.2' });
  assert.deepEqual(withExistingOwner(self, false, ['192.168.1.1', '192.168.1.2'], '192.168.1.1'), self);
  assert.deepEqual(withExistingOwner(self, true, ['192.168.1.2'], '192.168.1.1'), self, 'an online device follows its location');
  assert.deepEqual(withExistingOwner(self, false, [], '192.168.1.1'), self);
});

test('controlGate blocks (never queues) changes a router cannot take right now', () => {
  const node = { kind: 'node', ip: '192.168.1.2' } as const;
  const ok = { name: 'loft-ap', online: true, authenticated: true, readOnly: false };
  assert.deepEqual(controlGate({ kind: 'self' }, { ...ok, online: false }), { ok: true });
  assert.deepEqual(controlGate(node, ok), { ok: true });
  const off = controlGate(node, { ...ok, online: false });
  assert.equal(off.ok, false);
  assert.match(!off.ok ? off.reason : '', /offline/);
  const out = controlGate(node, { ...ok, authenticated: false });
  assert.equal(!out.ok && out.signInIp, '192.168.1.2');
  assert.match(!out.ok ? out.reason : '', /Sign in to loft-ap/);
  assert.equal(controlGate(node, { ...ok, readOnly: true }).ok, false, 'a read-only node session cannot change limits');
  const up = controlGate({ kind: 'upstream', ip: '192.168.1.1' }, { ...ok, name: 'Gateway' });
  assert.equal(up.ok, false);
  assert.equal(!up.ok && up.signInIp, undefined, 'the AP never signs in to its Gateway');

  const gate = deviceGate(node, {
    nodes: [{ ip: '192.168.1.2', name: 'monitored-ap', reachable: true }],
    auth: {},
    nameOf: (ip, fb = '') => (ip === '192.168.1.2' ? 'loft-ap' : fb)
  });
  assert.match(!gate.ok ? gate.reason : '', /loft-ap/, 'uses the live router name');
});

const rule = (over: Partial<ParentalRule>): ParentalRule => ({
  id: 'r', ids: ['r'], pauseIds: [], scheduleIds: [], mac: 'AA:00:00:00:00:01', paused: false, scheduled: false,
  mode: 'off', days: [], from: '21:00', to: '07:00', ...over
});
const router = (owner: string, over: Partial<RouterControls>): RouterControls => ({
  owner, parental: {}, blocks: {}, bw: {}, flowOffloading: false, reservations: {}, ...over
});

test('fleetControls merges limits from every router for badges and finds leftovers', () => {
  const mac = 'AA:00:00:00:00:01';
  const controls: FleetControls = {
    '192.168.1.1': router('192.168.1.1', { parental: { [mac]: rule({ scheduled: true, mode: 'scheduled', scheduleIds: ['s1'], ids: ['s1'], from: '22:00' }) } }),
    '192.168.1.2': router('192.168.1.2', {
      parental: { [mac]: rule({ paused: true, mode: 'paused', pauseIds: ['p1'], ids: ['p1'] }) },
      blocks: { [mac]: { id: 'b1', mac, enabled: true } }
    })
  };
  const merged = mergedLimits(controls, mac);
  assert.equal(merged.blocked, true);
  assert.equal(merged.blockId, 'b1');
  assert.equal(merged.parental?.paused, true, 'paused on the node');
  assert.equal(merged.parental?.scheduled, true, 'scheduled on the Gateway');
  assert.equal(merged.parental?.from, '22:00');
  assert.equal(merged.parental?.mode, 'paused');
  assert.deepEqual(ownersOf(controls, mac.toLowerCase()), ['192.168.1.1', '192.168.1.2']);
  assert.equal(limitsAt(controls, '192.168.1.1', mac).blocked, false);
  assert.equal(limitsAt(controls, '10.0.0.9', mac).parental, undefined);
  assert.deepEqual(Object.keys(limitMaps(controls).blockedByMac), [mac]);
  assert.equal(limitedDeviceCount(controls['192.168.1.2']), 1);
  assert.equal(limitedDeviceCount(undefined), 0);
});

test('parental/block rules on a node use that node\'s upstream zone and match every source zone', async () => {
  const mac = 'AA:BB:CC:00:77:05';
  const r = createMockRouter({
    uci: { firewall: structuredClone(NODE_FIREWALL) },
    handlers: { 'network.interface.dump': () => ROUTED_NODE_DUMP }
  });
  try {
    await pauseDevice(mac, 'Kid Tablet');
    await setBlocked(mac, 'Kid Tablet', true, null);
    const rules = Object.values(r.uci.firewall ?? {}).filter((s) => s['.type'] === 'rule');
    assert.equal(rules.length, 2);
    for (const s of rules) {
      assert.equal(s.src, '*');
      assert.equal(s.dest, 'lan', 'traffic from the routed subnet leaves this AP through its lan zone');
      assert.equal(s.src_mac, mac);
    }
  } finally {
    r.restore();
  }
});

test('changeLimits reports success only when the router really kept the change', async () => {
  const mac = 'AA:BB:CC:00:77:06';
  const r = createMockRouter({ uci: { firewall: structuredClone(GATEWAY_FIREWALL) } });
  try {
    await changeLimits({ kind: 'self' }, '', mac, (c) => pauseDevice(mac, 'Laptop', [], c), (l) => Boolean(l.parental?.paused));
    assert.equal((await loadParental())[mac]?.paused, true);
    await assert.rejects(
      changeLimits({ kind: 'self' }, '', mac, async () => {}, (l) => l.blocked),
      /did not keep the change/
    );
  } finally {
    r.restore();
  }
});

test('Wi-Fi kick is sent to the router the device is connected to', () => {
  assert.equal(clientForAp('192.168.1.1', '192.168.1.1'), defaultUbusClient);
  assert.equal(clientForAp('offline', '192.168.1.1'), defaultUbusClient);
  const node = clientForAp('192.168.1.2', '192.168.1.1');
  assert.notEqual(node, defaultUbusClient, 'Devices-table Kick used to go to the Gateway for a device on a node');
  assert.equal(node.targetIp, '192.168.1.2');
});
