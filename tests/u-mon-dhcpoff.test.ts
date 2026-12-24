// U-MON-DHCPOFF (HW-57, user decisions 2026-12-24): a Monitored AP whose own DHCP is off only bridges
// its clients to the Gateway. Static addresses go to the Gateway (as on an Adopted AP), Pause is
// disabled with a Gateway notice, and turning DHCP on asks first (two DHCP servers on one LAN).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'svelte/store';
import { createMockRouter } from './helpers/mockRouter';
import {
  isMonitoredDhcpOff,
  meshMembership,
  parentalChangeAllowed,
  monitoredDhcpOff,
  refreshMeshMembership,
  staticLeasePlace,
  staticLeasesOnGateway
} from '../src/lib/meshMembership';

const MON = { role: 'agent', mode: 'monitor', gateway_ip: '192.168.1.1' };
const dhcpLan = (ignore?: string) => ({
  dhcp: { lan: { '.type': 'dhcp', interface: 'lan', ...(ignore === undefined ? {} : { ignore }) } }
});
const src = (f: string) => readFileSync(f, 'utf8');

async function membershipFor(status: object, uci: Record<string, Record<string, Record<string, string>>>) {
  const r = createMockRouter({ uci, handlers: { 'flux.mesh.status': () => status } });
  try {
    await refreshMeshMembership(true);
    return { m: get(meshMembership), calls: r.calls };
  } finally {
    r.restore();
  }
}

test('a Monitored AP reads its own dhcp.lan.ignore; only ignore=1 counts as DHCP off', async () => {
  for (const [ignore, off] of [['1', true], ['0', false], [undefined, false]] as const) {
    const { m } = await membershipFor(MON, dhcpLan(ignore));
    assert.equal(m.ownDhcpOff, off, `ignore=${String(ignore)}`);
    assert.equal(isMonitoredDhcpOff(m), off);
    assert.equal(get(monitoredDhcpOff), off);
    assert.equal(staticLeasePlace(m), off ? 'gateway' : 'here', `ignore=${String(ignore)}`);
  }
});

test('a failed or missing dhcp read keeps the actions (never guessed "off")', async () => {
  // No dhcp config at all: uci get answers NOT_FOUND.
  const { m } = await membershipFor(MON, {});
  assert.equal(m.loaded, true);
  assert.equal(m.ownDhcpOff, false);
  assert.equal(staticLeasePlace(m), 'here');
  // dhcp present but no lan section.
  const { m: m2 } = await membershipFor(MON, { dhcp: {} });
  assert.equal(m2.ownDhcpOff, false);
});

test('only a Monitored AP is affected: Gateway, standalone and Adopted keep their behaviour', async () => {
  for (const [st, place] of [
    [{ role: 'controller' }, 'here'],
    [{ role: 'standalone' }, 'here'],
    [{ role: 'agent', mode: 'adopt', gateway_ip: '192.168.1.1' }, 'gateway']
  ] as const) {
    const { m } = await membershipFor(st, dhcpLan('1'));
    assert.equal(m.ownDhcpOff, false, JSON.stringify(st));
    assert.equal(get(monitoredDhcpOff), false);
    assert.equal(staticLeasePlace(m), place, JSON.stringify(st));
  }
  // The pure rule, without a router.
  assert.equal(isMonitoredDhcpOff({ role: 'agent', mode: 'monitor', ownDhcpOff: true }), true);
  assert.equal(isMonitoredDhcpOff({ role: 'agent', mode: 'adopt', ownDhcpOff: true }), false);
  assert.equal(isMonitoredDhcpOff({ role: 'controller', mode: 'monitor', ownDhcpOff: true }), false);
  assert.equal(isMonitoredDhcpOff({ role: 'agent', mode: 'monitor' }), false);
  assert.equal(staticLeasesOnGateway({ role: 'agent', mode: 'monitor', ownDhcpOff: true }), true);
  assert.equal(staticLeasesOnGateway({ role: 'agent', mode: 'monitor', ownDhcpOff: false }), false);
  assert.equal(staticLeasePlace({ role: 'agent', mode: 'monitor', ownDhcpOff: true, loaded: false }), 'pending');
});

test('the dhcp state is read with the same uci call the LAN page uses, and only on a Monitored AP', async () => {
  const mon = await membershipFor(MON, dhcpLan('1'));
  const dhcpReads = (c: { object: string; method: string; params: Record<string, unknown> }[]) =>
    c.filter((x) => x.object === 'uci' && x.method === 'get' && x.params.config === 'dhcp');
  assert.deepEqual(
    dhcpReads(mon.calls).map((x) => x.params),
    [{ config: 'dhcp', section: 'lan' }]
  );
  const gw = await membershipFor({ role: 'controller' }, dhcpLan('1'));
  assert.equal(dhcpReads(gw.calls).length, 0);
  assert.match(src('src/lib/lan.ts'), /getUciSection\('dhcp', 'lan', client\)/);
});

test('static-address actions everywhere follow staticLeasePlace (so they move to the Gateway link)', () => {
  for (const f of [
    'src/screens/Devices.svelte',
    'src/components/lan/LanLeasesTab.svelte',
    'src/components/devices/DevicesTable.svelte',
    'src/components/drawer/DrawerAddress.svelte'
  ]) {
    assert.match(src(f), /staticLeasePlace\(\$meshMembership\)/, f);
    assert.match(src(f), /<StaticOnGateway( short)? \/>/, f);
  }
});

test('Pause is disabled with a Gateway notice on a Monitored AP with DHCP off; Resume stays', () => {
  const pc = src('src/screens/ParentalControls.svelte');
  assert.match(pc, /\{#if \$monitoredDhcpOff\}\s*<ParentalOnGateway \/>\s*\{\/if\}\s*<div class="seg"/);
  assert.match(pc, /function pause\(\) \{\s*if \(\$monitoredDhcpOff\) return;/);
  const head = src('src/components/parental/ParentalDeviceHead.svelte');
  assert.match(head, /onclick=\{onPause\}\s*disabled=\{busy \|\| !canEdit \|\| \$monitoredDhcpOff\}/);
  assert.match(src('src/components/ParentalOnGateway.svelte'), /Parental rules are set on the Gateway\./);
  assert.match(head, /onclick=\{onResume\} disabled=\{busy \|\| !canEdit\}/);
  const drawer = src('src/components/drawer/DrawerActions.svelte');
  assert.match(drawer, /onclick=\{onPause\}\s*disabled=\{busy \|\| !canEdit \|\| \$monitoredDhcpOff\}/);
  assert.match(src('src/components/DeviceDrawer.svelte'), /if \(!row \|\| \$monitoredDhcpOff\) return;/);
  const people = src('src/components/parental/ParentalPeople.svelte');
  assert.match(people, /pauseLocked = \$derived\(\$monitoredDhcpOff\)/);
  assert.equal(people.match(/onclick=\{\(\) => doPause\(p, '[a-z0-9]+'\)\} disabled=\{busy \|\| pauseLocked\}/g)?.length, 3);
  assert.match(people, /async function doPause\(p: Person, mode: PauseMode\) \{\s*if \(pauseLocked\) return;/);
  assert.match(people, /onclick=\{\(\) => doResume\(p\)\} disabled=\{busy\}/);
  // The notice links only to a validated Gateway address (gatewayFluxUrl), as StaticOnGateway.
  const note = src('src/components/ParentalOnGateway.svelte');
  assert.match(note, /gatewayFluxUrl\(gwIp, location\.protocol\)/);
  assert.match(note, /\{#if gwUrl\}/);
  assert.doesNotMatch(note, /\{@html/);
});

test('turning DHCP on asks first on a Monitored AP with DHCP off; Cancel leaves it off', () => {
  const ip = src('src/components/lan/LanIpTab.svelte');
  assert.doesNotMatch(ip, /bind:checked=\{cfg\.dhcp\}/, 'the switch no longer writes cfg.dhcp by itself');
  assert.match(ip, /checked=\{cfg\.dhcp\}\s*onchange=\{onDhcpToggle\}/);
  assert.match(
    ip,
    /if \(on && !cfg\.dhcp && \$monitoredDhcpOff\) \{\s*e\.currentTarget\.checked = false;\s*confirmDhcpOn = true;\s*return;\s*\}\s*cfg\.dhcp = on;/
  );
  assert.match(ip, /onConfirm=\{\(\) => \{\s*cfg\.dhcp = true;\s*confirmDhcpOn = false;\s*\}\}/);
  assert.match(ip, /onCancel=\{\(\) => \(confirmDhcpOn = false\)\}/);
  // After a kept LAN apply the membership is re-read, so the AP's actions follow its new DHCP state.
  assert.match(src('src/screens/Lan.svelte'), /void refreshMeshMembership\(true\);/);
});

test('demo mock: ?meshrole=monitor&dhcpoff=1 is a Monitored AP with dhcp.lan.ignore=1', () => {
  const mock = src('src/lib/mockUbus.ts');
  assert.match(
    mock,
    /MOCK_START_ROLE === 'monitor' && new URLSearchParams\(location\.search\)\.get\('dhcpoff'\) === '1'[^\n]*\n\s*MOCK_UCI\.dhcp\.lan = \{ \.\.\.MOCK_UCI\.dhcp\.lan, ignore: '1' \};/
  );
});

// U-MON-DHCPOFF-2 (user decision "Lock all of them"): Block, schedule and bandwidth limit as well;
// turning a rule off or removing it always stays possible, so nothing gets stuck.
test('parentalChangeAllowed: only "leave it off" changes on a locked AP; everything elsewhere', () => {
  assert.equal(parentalChangeAllowed(false, true), true);
  assert.equal(parentalChangeAllowed(false, false), true);
  assert.equal(parentalChangeAllowed(true, false), true, 'Unblock / schedule off / limit off');
  assert.equal(parentalChangeAllowed(true, true), false, 'new or edited rule');
});

test('Block Internet is disabled on a locked AP, Unblock stays (page header and drawer)', () => {
  const tip = "tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.')";
  for (const f of ['src/components/parental/ParentalDeviceHead.svelte', 'src/components/drawer/DrawerActions.svelte']) {
    const s = src(f);
    assert.match(s, /onclick=\{onToggleBlock\}\s*disabled=\{busy \|\| !canEdit \|\| \(\$monitoredDhcpOff && !blocked\)\}/, f);
    assert.ok(s.includes(`title={$monitoredDhcpOff && !blocked ? ${tip} : undefined}`), f);
  }
  for (const f of ['src/screens/ParentalControls.svelte', 'src/components/DeviceDrawer.svelte']) {
    assert.match(src(f), /const next = !\w+\.blocked;\s*if \(!parentalChangeAllowed\(\$monitoredDhcpOff, next\)\) return;/, f);
  }
});

test('schedule and bandwidth limit: can be turned off, saved off or removed, never turned on or edited', () => {
  for (const f of [
    'src/components/parental/ParentalSchedule.svelte',
    'src/components/parental/ParentalBandwidth.svelte',
    'src/components/drawer/DrawerParental.svelte',
    'src/components/drawer/DrawerBandwidth.svelte'
  ]) {
    const s = src(f);
    assert.match(s, /const locked = \$derived\(\$monitoredDhcpOff\);/, f);
    // The on/off switch: only switching off while locked.
    assert.match(s, /bind:checked=\{draft\.enabled\} disabled=\{[^}]*\(locked && !draft\.enabled\)\}/, f);
    // Days / hours / Mbps fields: never editable while locked.
    assert.match(s, /!draft\.enabled \|\| locked/, f);
    // Save: only a save that leaves the rule off.
    assert.match(s, /onclick=\{onSave\}\s*disabled=\{[^}]*\(locked && draft\.enabled\)\}/, f);
    // Remove / Remove all limits keep their old condition.
    assert.doesNotMatch(s, /onclick=\{onRemove(All)?\}[^>]*locked/, f);
  }
  const pc = src('src/screens/ParentalControls.svelte');
  assert.match(pc, /async function saveSchedule\(\): Promise<boolean> \{\s*if \(!sel \|\| !parentalChangeAllowed\(\$monitoredDhcpOff, pd\.enabled\)\) return false;/);
  assert.match(pc, /async function saveBandwidth\(\): Promise<boolean> \{\s*if \(!sel \|\| !parentalChangeAllowed\(\$monitoredDhcpOff, bw\.enabled\)\) return false;/);
  const dr = src('src/components/DeviceDrawer.svelte');
  assert.match(dr, /function doSaveBw\(\): Promise<boolean> \{\s*if \(!row \|\| !parentalChangeAllowed\(\$monitoredDhcpOff, bw\.enabled\)\)/);
  assert.match(dr, /function doSaveParental\(\): Promise<boolean> \{\s*if \(!row \|\| !parentalChangeAllowed\(\$monitoredDhcpOff, pd\.enabled\)\)/);
});

test('People bedtime: can be turned off and saved, not turned on or edited, on a locked AP', () => {
  const people = src('src/components/parental/ParentalPeople.svelte');
  assert.match(people, /bind:checked=\{d\.enabled\} disabled=\{readOnly \|\| busy \|\| \(pauseLocked && !d\.enabled\)\}/);
  assert.equal(people.match(/!d\.enabled \|\| pauseLocked\}/g)?.length, 3, 'days, From, To');
  assert.match(people, /onclick=\{\(\) => doSaveBedtime\(p\)\} disabled=\{busy \|\| \(pauseLocked && d\.enabled\)\}/);
  assert.match(people, /if \(!d \|\| readOnly \|\| !parentalChangeAllowed\(pauseLocked, d\.enabled\)\) return;/);
  // Remove person stays (it deletes rules).
  assert.match(people, /onclick=\{\(\) => \(delTarget = p\)\} disabled=\{busy\}/);
});

test('Devices table: the Block internet switch can only unblock on a locked AP', () => {
  const t = src('src/components/devices/DevicesTable.svelte');
  assert.match(t, /onchange=\{\(\) => onToggleBlock\(r\)\}\s*disabled=\{\$session\.readOnly \|\| busy === r\.mac \|\| \(\$monitoredDhcpOff && !r\.blocked\)\}/);
  assert.match(src('src/screens/Devices.svelte'), /async function toggleBlock\(r: FleetDeviceRow\) \{[^}]*if \(!parentalChangeAllowed\(\$monitoredDhcpOff, !r\.blocked\)\) return;/);
});
