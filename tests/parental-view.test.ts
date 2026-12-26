// Parental Controls logic split out in U-R5k: the device list (online + offline with limits), hand-over
// from another screen, order and search, and the bandwidth limit address rule (C-66, U-R7a).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { FleetControls, DeviceLimits } from '../src/lib/fleetControls';
import type { Client } from '../src/lib/net';
import {
  clientForTarget,
  filterClients,
  mergeKnownClients,
  ruleRank,
  sortClients
} from '../src/lib/parentalView';
import { bwSaveCheck, parentalPlan } from '../src/lib/deviceDrawer';
import { readSource } from './helpers/source';

const client = (mac: string, name: string, ip = '192.168.1.20'): Client => ({
  id: mac,
  name,
  mac,
  ip,
  kind: 'd-generic',
  band: '5',
  signal: 3
});
const NONE: DeviceLimits = { blocked: false, blockId: null, parental: undefined, bw: undefined };

test('mergeKnownClients adds offline devices that still have a limit on any router, once', () => {
  const online = [client('AA:00:00:00:00:01', 'Laptop')];
  const controls = {
    gw: {
      blocks: { 'AA:00:00:00:00:01': {}, 'AA:00:00:00:00:02': {} },
      parental: {},
      bw: { 'AA:00:00:00:00:03': { name: 'TV', ip: '192.168.1.30' } }
    },
    ap: { blocks: { 'AA:00:00:00:00:02': {} }, parental: {}, bw: {} }
  } as unknown as FleetControls;
  const devs = { 'AA:00:00:00:00:02': { name: 'Phone', ip: '', reservedIp: '192.168.1.40', kind: 'd-phone' } } as never;
  const out = mergeKnownClients(online, controls, devs);
  assert.deepEqual(
    out.map((c) => [c.name, c.ip]),
    [
      ['Laptop', '192.168.1.20'],
      ['Phone', '192.168.1.40'],
      ['TV', '192.168.1.30']
    ]
  );
});

test('clientForTarget selects a listed device, or adds an unknown one at the top', () => {
  const list = [client('aa:00:00:00:00:01', 'Laptop')];
  const found = clientForTarget({ mac: 'AA:00:00:00:00:01' }, list);
  assert.equal(found.match, list[0]);
  assert.equal(found.clients, list);
  const added = clientForTarget({ mac: 'aa:00:00:00:00:09', name: 'Console' }, list);
  assert.equal(added.match.id, 'AA:00:00:00:00:09');
  assert.equal(added.match.ip, 'offline');
  assert.deepEqual(
    added.clients.map((c) => c.name),
    ['Console', 'Laptop']
  );
});

test('blocked or paused first, then limited, then the rest by name; search by name, IP or MAC', () => {
  assert.equal(ruleRank({ ...NONE, blocked: true }), 0);
  assert.equal(ruleRank({ ...NONE, bw: { enabled: true, downMbps: 5, upMbps: null } as never }), 1);
  assert.equal(ruleRank({ ...NONE, bw: { enabled: false, downMbps: 5, upMbps: null } as never }), 2);
  assert.equal(ruleRank(undefined), 2);
  const list = [client('M1', 'Zed'), client('M2', 'Amy'), client('M3', 'Bob', '10.0.0.7')];
  const merged = { M1: { ...NONE, blocked: true }, M2: NONE, M3: NONE };
  assert.deepEqual(
    sortClients(list, merged).map((c) => c.name),
    ['Zed', 'Amy', 'Bob']
  );
  assert.deepEqual(
    filterClients(list, ' 10.0.0 ').map((c) => c.name),
    ['Bob']
  );
  assert.deepEqual(
    filterClients(list, 'm2').map((c) => c.name),
    ['Amy']
  );
  assert.equal(filterClients(list, '  ').length, 3);
});

test('C-66: Parental Controls keys a download limit on the static reservation only, like the Device Inspector', () => {
  const mac = 'AA:BB:CC:11:33:01';
  // Online with a lease but no reservation: refused (the lease can move to another device).
  const noRes = bwSaveCheck({ enabled: true, down: '5', up: '' }, { mac, name: 'TV', reservedIp: null });
  assert.equal(noRes.ok, false);
  assert.match(!noRes.ok ? noRes.error : '', /static IP reservation/);
  // Reserved: keyed on the reservation.
  const res = bwSaveCheck({ enabled: true, down: '5', up: '' }, { mac, name: 'TV', reservedIp: '10.20.30.130' });
  assert.equal(res.ok && res.limit.ip, '10.20.30.130');
  // Upload-only needs no address.
  assert.equal(bwSaveCheck({ enabled: true, down: '', up: '2' }, { mac, name: 'TV', reservedIp: null }).ok, true);
  // The screen uses this rule, not its own lease-IP fallback.
  const src = readSource('src/screens/ParentalControls.svelte');
  assert.match(src, /reservedIp: data\.devByMac\[selMac\]\?\.reservedIp \?\? null \}\);/);
  assert.match(src, /bwSaveCheck\(draft, \{ mac: macOf\(dev\), name: dev\.name, reservedIp: dev\.reservedIp \?\? null \}\)/);
  assert.doesNotMatch(src, /parentalBwIp/);
});

test('equal start and end times are refused', () => {
  const plan = parentalPlan(
    { enabled: true, days: ['Mon'], from: '10:00', to: '10:00' },
    null
  );
  assert.deepEqual(plan, { kind: 'error', error: 'The start and end times must be set and different.' });
});
