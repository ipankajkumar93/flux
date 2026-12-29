// Devices screen logic split out in U-R5g: status / AP / connection filters and pill counts, search,
// keeping a typed static IP across polls, and the per-device actions with fake router deps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { FleetDeviceRow } from '../src/lib/fleet';
import {
  apOptions,
  applicableWifiBands,
  connOptions,
  filterDevices,
  keepDraftIps,
  keepOffered,
  statusFilter,
  togglePill
} from '../src/lib/devicesView';
import {
  kickDevice,
  renameDeviceAt,
  reserveAddress,
  reserveDevice,
  toggleBlockAt,
  unreserveDevice,
  wakeDevice,
  type DeviceCtx
} from '../src/lib/devicesRun';

const GW = '192.168.1.1';

function row(over: Partial<FleetDeviceRow> = {}): FleetDeviceRow {
  return {
    mac: 'AA:BB:CC:00:00:01',
    name: 'Laptop',
    ip: '192.168.1.20',
    online: true,
    band: '5',
    signal: 3,
    kind: 'i-laptop',
    reservedIp: null,
    reserveId: null,
    draftIp: '192.168.1.20',
    blocked: false,
    blockId: null,
    apIp: GW,
    apName: 'Gateway',
    vlanId: '—',
    portLabel: '',
    linkSpeedMbps: null,
    downMbps: null,
    upMbps: null,
    rxBytes: null,
    txBytes: null,
    controlAt: { kind: 'self' },
    ...over
  } as FleetDeviceRow;
}

const rows = [
  row(),
  row({ mac: 'AA:BB:CC:00:00:02', name: 'TV', band: 'wired', reservedIp: '192.168.1.30', reserveId: 'cfg1' }),
  row({ mac: 'AA:BB:CC:00:00:03', name: 'Phone', band: '24', apIp: '192.168.1.2', apName: 'Office', blocked: true }),
  row({ mac: 'AA:BB:CC:00:00:04', name: 'Old', online: false, band: 'wired', apIp: 'offline' })
];
const noLimits = { parentalByMac: {}, bwByMac: {} };

test('statusFilter: online, offline, static IP, blocked, parental and limited tabs', () => {
  const names = (f: Parameters<typeof statusFilter>[1], lim = noLimits) =>
    statusFilter(rows, f, lim).map((r) => r.name);
  assert.equal(names('all').length, 4);
  assert.deepEqual(names('offline'), ['Old']);
  assert.deepEqual(names('static-ip'), ['TV']);
  assert.deepEqual(names('blocked'), ['Phone']);
  const lim = {
    parentalByMac: { 'AA:BB:CC:00:00:01': { mode: 'schedule' }, 'AA:BB:CC:00:00:02': { mode: 'off' } },
    bwByMac: {
      'AA:BB:CC:00:00:03': { enabled: true, downMbps: 5, upMbps: 0 },
      'AA:BB:CC:00:00:01': { enabled: false, downMbps: 5 }
    }
  } as never;
  assert.deepEqual(names('parental', lim), ['Laptop']);
  assert.deepEqual(names('limited', lim), ['Phone']);
});

test('connection pills: Wireless only with two or more bands; counts are online devices', () => {
  const bands = applicableWifiBands(
    [
      { band: '6', disabled: true },
      { band: '5', disabled: false }
    ],
    rows
  );
  assert.deepEqual(bands, ['24', '5']);
  const opts = connOptions(rows, bands);
  assert.deepEqual(
    opts.map((o) => [o.id, o.count]),
    [
      ['all', 4],
      ['wired', 1],
      ['wireless', 2],
      ['24', 1],
      ['5', 1]
    ]
  );
  const one = connOptions(rows, ['5']);
  assert.equal(
    one.find((o) => o.id === 'wireless'),
    undefined
  );
  assert.match(one.at(-1)!.label, /^Wireless \(/);
});

test('AP pills: the Gateway above appears only with clients; beacons use the shared names', () => {
  const ctx = {
    gatewayIp: GW,
    selfLabel: 'Gateway (OpenWrt)',
    meshRole: 'controller',
    meshMode: '',
    controllerIp: '10.0.0.1',
    controllerLabel: 'Upstream',
    beacons: [{ ip: '192.168.1.2', name: 'office', mode: 'adopt' }],
    nameOf: (ip: string, fb: string) => (ip === '192.168.1.2' ? 'Office AP' : fb)
  } as never;
  const opts = apOptions(rows, ctx);
  assert.deepEqual(
    opts.map((o) => [o.id, o.label, o.count]),
    [
      ['all', 'All APs', 4],
      [GW, 'Gateway (OpenWrt)', 2],
      ['192.168.1.2', 'Office AP', 1]
    ]
  );
  assert.equal(opts[2]!.cls, 'node-adopt');
});

test('togglePill and keepOffered', () => {
  assert.deepEqual(togglePill(['a'], 'all'), []);
  assert.deepEqual(togglePill(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(togglePill(['a', 'b'], 'a'), ['b']);
  const sel = ['a', 'gone'];
  assert.deepEqual(keepOffered(sel, [{ id: 'all' }, { id: 'a' }]), ['a']);
  const same = ['a'];
  assert.equal(keepOffered(same, [{ id: 'a' }]), same, 'unchanged selection keeps its identity (no effect loop)');
});

test('filterDevices: AP, connection (online only) and search over name, IP, MAC and AP name', () => {
  const names = (ap: string[], conn: ('wired' | 'wireless' | '24' | '5' | '6')[], q = '') =>
    filterDevices(rows, ap, conn, q).map((r) => r.name);
  assert.deepEqual(names([GW], []), ['Laptop', 'TV']);
  assert.deepEqual(names([], ['wired']), ['TV']);
  assert.deepEqual(names([], ['wireless']), ['Laptop', 'Phone']);
  assert.deepEqual(names([], ['24', 'wired']), ['TV', 'Phone']);
  assert.deepEqual(names([], [], ' office '), ['Phone']);
  assert.deepEqual(names([], [], '00:04'), ['Old']);
});

test('keepDraftIps keeps a typed address across a poll, not across a save or a changed reservation', () => {
  const prev = [row({ reservedIp: '192.168.1.30', reserveId: 'c', draftIp: '192.168.1.99' })];
  const next = [row({ reservedIp: '192.168.1.30', reserveId: 'c', draftIp: '192.168.1.30' })];
  assert.equal(keepDraftIps(next, prev, false)[0]!.draftIp, '192.168.1.99');
  assert.equal(keepDraftIps(next, prev, true)[0]!.draftIp, '192.168.1.30');
  const moved = [row({ reservedIp: '192.168.1.31', reserveId: 'c', draftIp: '192.168.1.31' })];
  assert.equal(keepDraftIps(moved, prev, false)[0]!.draftIp, '192.168.1.31');
});

function fakeDeps(over: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const toasts: string[] = [];
  const deps = {
    reserveIp: async (mac: string, ip: string) => void calls.push(`reserve ${mac} ${ip}`),
    removeReservation: async (id: string) => void calls.push(`unreserve ${id}`),
    renameDevice: async (mac: string, name: string) => void calls.push(`rename ${mac} ${name}`),
    setBlocked: async () => void calls.push('setBlocked'),
    wake: async (mac: string) => void calls.push(`wake ${mac}`),
    kickClient: async (ifname: string, mac: string) => void calls.push(`kick ${ifname} ${mac}`),
    changeLimits: async (_t: unknown, _g: string, _m: string, change: (c: unknown) => Promise<void>) => {
      calls.push('changeLimits');
      await change({});
    },
    toast: (m: string, k = 'success') => void toasts.push(`${k}:${m}`),
    ...over
  };
  return { deps: deps as never, calls, toasts };
}
const ctx: DeviceCtx = { controls: {}, gatewayIp: GW, gateCtx: { nodes: [], auth: {}, nameOf: (_ip, fb) => fb ?? '' } };

test('reserveAddress: typed address for a reserved device, current address otherwise; invalid → empty', () => {
  assert.equal(reserveAddress({ reservedIp: '1.2.3.4', draftIp: ' 192.168.1.9 ', ip: 'x' }), '192.168.1.9');
  assert.equal(reserveAddress({ reservedIp: null, draftIp: 'x', ip: '192.168.1.20' }), '192.168.1.20');
  assert.equal(reserveAddress({ reservedIp: '1.2.3.4', draftIp: '999.1.1.1', ip: '' }), '');
});

test('reserveDevice: an invalid address never reaches the router; a valid one does after start()', async () => {
  const f = fakeDeps();
  let started = 0;
  assert.equal(
    await reserveDevice(row({ reservedIp: '192.168.1.30', draftIp: 'nope' }), ctx, () => started++, f.deps),
    false
  );
  assert.deepEqual(f.calls, []);
  assert.equal(started, 0);
  assert.match(f.toasts[0]!, /^error:Enter a valid IP/);
  assert.equal(await reserveDevice(row(), ctx, () => started++, f.deps), true);
  assert.deepEqual(f.calls, ['reserve AA:BB:CC:00:00:01 192.168.1.20']);
  assert.equal(started, 1);
});

test('router failures are reported and return false', async () => {
  const boom = async () => {
    throw new Error('Access denied');
  };
  const f = fakeDeps({ reserveIp: boom, removeReservation: boom, renameDevice: boom, kickClient: boom, wake: boom });
  assert.equal(await reserveDevice(row(), ctx, () => {}, f.deps), false);
  assert.equal(await unreserveDevice(row({ reserveId: 'cfg1' }), ctx, () => {}, f.deps), false);
  assert.equal(await renameDeviceAt(row(), 'NAS', ctx, () => {}, f.deps), false);
  assert.equal(await kickDevice(row({ ifname: 'phy0-ap0' }), GW, f.deps), false);
  await wakeDevice(row(), f.deps);
  assert.equal(f.toasts.filter((t) => t.startsWith('error:')).length, 5);
  assert.ok(f.toasts.some((t) => /Could not disconnect Wi-Fi client/.test(t)));
  assert.ok(f.toasts.some((t) => /etherwake/.test(t)));
});

test('unreserve without a reservation and kick without a Wi-Fi interface do nothing', async () => {
  const f = fakeDeps();
  assert.equal(await unreserveDevice(row(), ctx, () => {}, f.deps), false);
  assert.equal(await kickDevice(row(), GW, f.deps), false);
  assert.deepEqual(f.calls, []);
});

test('toggleBlockAt blocks through the owning router and reports done; a failure says why', async () => {
  const f = fakeDeps();
  assert.equal(await toggleBlockAt(row(), ctx, () => {}, f.deps), 'done');
  assert.deepEqual(f.calls, ['changeLimits', 'setBlocked']);
  assert.match(f.toasts.at(-1)!, /Laptop blocked from the internet/);
  const g = fakeDeps({
    changeLimits: async () => {
      throw new Error('not applied');
    }
  });
  assert.equal(await toggleBlockAt(row(), ctx, () => {}, g.deps), 'failed');
  assert.match(g.toasts.at(-1)!, /^error:Could not change the block setting: not applied/);
});

// Regression (found in the U-R5g tour): the static IP field bound to a per-render copy of the row (the copy
// that carries the live AP name), so on an online device a typed address snapped back to the saved one,
// Save stayed disabled and a poll dropped it. The table now writes the draft into the page's own rows.
test('the static IP field writes its draft into the page rows, not into a render copy', () => {
  const table = readFileSync('src/components/devices/DeviceIpCell.svelte', 'utf8');
  assert.doesNotMatch(table, /bind:value=\{r\.draftIp\}/);
  assert.match(table, /oninput=\{\(e\) => onDraftIp\(r\.mac, e\.currentTarget\.value\)\}/);
  const page = readFileSync('src/screens/Devices.svelte', 'utf8');
  assert.match(
    page,
    /function setDraftIp\(mac: string, value: string\) \{\s*const row = data\.rows\.find\(\(x\) => x\.mac === mac\);\s*if \(row\) row\.draftIp = value;/
  );
  assert.match(page, /onDraftIp=\{setDraftIp\}/);
});
