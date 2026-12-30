// Device Inspector logic split out in U-R5i: which row is shown for a MAC, the initial static IP,
// bandwidth and parental drafts (dirty check, save checks) and the parental save plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { DeviceRow } from '../src/lib/devices';
import type { FleetDeviceRow, FleetSnapshot } from '../src/lib/fleet';
import type { FleetControls } from '../src/lib/fleetControls';
import type { ParentalRule } from '../src/lib/parental';
import {
  bwDraftFrom,
  bwKey,
  bwSaveCheck,
  draftsToKeep,
  drawerRow,
  rowAfterReload,
  initialDraftIp,
  parentalDraftFrom,
  parentalKey,
  parentalPlan,
  toggleDay
} from '../src/lib/deviceDrawer';

const MAC = 'AA:BB:CC:00:00:01';
const base: DeviceRow = {
  mac: MAC.toLowerCase(),
  name: 'Laptop',
  ip: '192.168.1.20',
  online: true,
  band: '5',
  signal: 3,
  kind: 'd-laptop',
  reservedIp: '192.168.1.20',
  reserveId: 'cfg1',
  draftIp: '192.168.1.20',
  blocked: false,
  blockId: null
} as DeviceRow;
const snap = (devices: Partial<FleetDeviceRow>[] = []) =>
  ({ gatewayIp: '192.168.1.1', selfLabel: 'Gateway (OpenWrt)', devices, beacons: [] }) as unknown as FleetSnapshot;

test('drawerRow: the fleet row keeps the local name and reservation', () => {
  const fleet = {
    ...base,
    mac: MAC,
    name: 'laptop-hint',
    reservedIp: null,
    reserveId: null,
    apIp: '192.168.1.2',
    apName: 'Office'
  };
  const r = drawerRow(MAC, snap([fleet]), [base], {}, '192.168.1.1');
  assert.equal(r?.name, 'Laptop');
  assert.equal(r?.reserveId, 'cfg1');
  assert.equal(r?.apName, 'Office');
});

test('drawerRow: a local-only row is placed on this router, or Offline', () => {
  const on = drawerRow(MAC, snap(), [base], {}, '192.168.1.1');
  assert.equal(on?.apIp, '192.168.1.1');
  assert.equal(on?.apName, 'Gateway (OpenWrt)');
  const off = drawerRow(MAC, null, [{ ...base, online: false }], {}, '');
  assert.equal(off?.apIp, 'offline');
  assert.equal(off?.apName, 'Offline');
  assert.equal(drawerRow(MAC, null, [base], {}, '')?.apName, 'Router');
});

test('drawerRow: a device known only from a Monitored AP reservation; unknown → null', () => {
  const controls = {
    '192.168.1.3': {
      owner: '192.168.1.3',
      reservations: { [MAC]: { mac: MAC, name: 'Printer', ip: '192.168.1.60', id: 'r9' } },
      blocks: {},
      parental: {},
      bw: {}
    }
  } as unknown as FleetControls;
  const r = drawerRow(MAC, snap(), [], controls, '192.168.1.1');
  assert.equal(r?.name, 'Printer');
  assert.equal(r?.reservedIp, '192.168.1.60');
  assert.equal(r?.online, false);
  assert.equal(drawerRow('AA:BB:CC:00:00:99', snap(), [], controls, '192.168.1.1'), null);
});

test('initialDraftIp: reservation first, then an IPv4 lease, never an IPv6 address', () => {
  assert.equal(initialDraftIp({ reservedIp: '192.168.1.30', ip: '192.168.1.20' }), '192.168.1.30');
  assert.equal(initialDraftIp({ reservedIp: null, ip: '192.168.1.20' }), '192.168.1.20');
  assert.equal(initialDraftIp({ reservedIp: null, ip: 'fd00::5' }), '');
});

test('bandwidth draft: dirty only on a real change; save checks', () => {
  const rule = { id: 'b', mac: MAC, ip: '192.168.1.30', name: 'TV', enabled: true, downMbps: 10, upMbps: null };
  const d = bwDraftFrom(rule);
  assert.deepEqual(d, { enabled: true, down: '10', up: '' });
  assert.equal(bwKey({ ...d, down: 10 }), bwKey(d), 'a number typed in the field equals the saved string');
  assert.notEqual(bwKey({ ...d, up: '5' }), bwKey(d));
  assert.deepEqual(bwDraftFrom(null), { enabled: false, down: '', up: '' });

  const row = { mac: MAC, name: 'TV', reservedIp: '192.168.1.30' };
  assert.equal(bwSaveCheck({ enabled: true, down: '', up: '' }, row).ok, false);
  const bad = bwSaveCheck({ enabled: true, down: '-1', up: '' }, row);
  assert.equal(bad.ok, false);
  const upOnly = bwSaveCheck({ enabled: true, down: '', up: '5' }, { ...row, reservedIp: null });
  assert.ok(upOnly.ok, 'an upload-only limit needs no reservation');
  const paused = bwSaveCheck({ enabled: false, down: '10', up: '' }, { ...row, reservedIp: null });
  assert.ok(paused.ok && paused.limit.enabled === false);
});

const rule = (over: Partial<ParentalRule> = {}): ParentalRule => ({
  id: 'p',
  ids: ['s1'],
  pauseIds: [],
  scheduleIds: ['s1'],
  mac: MAC,
  paused: false,
  scheduled: true,
  mode: 'scheduled',
  days: ['Mon', 'Tue'],
  from: '22:00',
  to: '06:00',
  ...over
});

test('parental draft: defaults, saved schedule, day order does not make it dirty', () => {
  const def = parentalDraftFrom(null);
  assert.equal(def.enabled, false);
  assert.equal(def.from, '21:00');
  assert.equal(def.to, '07:00');
  assert.equal(def.days.length, 7);
  const saved = parentalDraftFrom(rule());
  assert.deepEqual(saved, { enabled: true, days: ['Mon', 'Tue'], from: '22:00', to: '06:00' });
  assert.equal(parentalKey({ ...saved, days: ['Tue', 'Mon'] }), parentalKey(saved));
  assert.deepEqual(toggleDay(['Mon'], 'Tue'), ['Mon', 'Tue']);
  assert.deepEqual(toggleDay(['Mon', 'Tue'], 'Mon'), ['Tue']);
});

test('parentalPlan: schedule, refuse bad input, turn off a saved schedule, or nothing', () => {
  const d = parentalDraftFrom(rule());
  assert.deepEqual(parentalPlan({ ...d, days: ['Tue', 'Mon'] }, rule()), {
    kind: 'schedule',
    days: ['Mon', 'Tue'],
    from: '22:00',
    to: '06:00'
  });
  assert.deepEqual(parentalPlan({ ...d, days: [] }, rule()), { kind: 'error', error: 'Select at least one day.' });
  assert.equal(parentalPlan({ ...d, to: '22:00' }, rule()).kind, 'error');
  assert.deepEqual(parentalPlan({ ...d, enabled: false }, rule()), { kind: 'clear', ids: ['s1'] });
  assert.deepEqual(parentalPlan({ ...d, enabled: false }, null), { kind: 'none' });
});

test('HW-72: the reload after a save keeps what was typed meanwhile and other unsaved fields', () => {
  const atStart = { name: 'Tab', ip: '192.168.1.50', bw: 'a', parental: 'p' };
  const clean = { name: false, ip: false, bw: false, parental: false };
  const keep = (o: Partial<Parameters<typeof draftsToKeep>[0]>) =>
    [...draftsToKeep({ atStart, now: atStart, dirtyAtStart: clean, saved: null, ...o })].sort();
  assert.deepEqual(keep({ saved: 'name', dirtyAtStart: { ...clean, name: true } }), [], 'the saved field is read back');
  assert.deepEqual(keep({ saved: 'name', now: { ...atStart, name: 'Tab 2' } }), ['name'], 'typed while saving');
  assert.deepEqual(keep({ saved: 'name', dirtyAtStart: { ...clean, name: true, ip: true } }), ['ip'], 'unsaved before');
  assert.deepEqual(keep({ now: { ...atStart, parental: 'q' } }), ['parental']);
});

test('HW-70, HW-73: no "Delete static IP" without one, and nothing to save when the name is unchanged', () => {
  const ui = readFileSync('src/components/drawer/DrawerAddress.svelte', 'utf8');
  assert.match(ui, /\{#if row\.reserveId && row\.reservedIp\}/);
  assert.match(ui, /disabled=\{busy \|\| !gateOk \|\| nameUnchanged\}/);
});

// Regression (HW-81, HIL 2026-12-29): right after Pause the device was in no list for a second (its Wi-Fi reconnected);
// the open panel turned into "Device details not found." for good, without "Resume Internet".
test('HW-81: an open panel keeps its device when one re-read misses it, never another device', () => {
  const shown = { mac: MAC.toLowerCase(), name: 'before' };
  const read = { mac: MAC, name: 'after' };
  assert.equal(rowAfterReload(MAC, read, shown), read);
  assert.equal(rowAfterReload(MAC, null, shown), shown);
  assert.equal(rowAfterReload(MAC, null, { mac: 'AA:BB:CC:00:00:99', name: 'other' }), null);
  assert.equal(rowAfterReload(MAC, null, null), null);
  assert.match(readFileSync('src/components/DeviceDrawer.svelte', 'utf8'), /row = rowAfterReload\(normMac, drawerRow\(/);
});

test('U-NOMOCK: the drawer is loaded after the start; a click before that opens it, a failed load is said', () => {
  const s = readFileSync('src/components/Shell.svelte', 'utf8');
  assert.doesNotMatch(s, /import DeviceDrawer from/);
  assert.match(s, /onMount\(\(\) => \{[\s\S]*void loadDrawer\(\)\.catch/);
  assert.match(s, /if \(!\$inspectedDeviceMac [\s\S]{0,120}loadDrawer\(\)\.catch\(\(\) => \{\s*toast\([\s\S]{0,140}inspectedDeviceMac\.set\(null\)/);
});
