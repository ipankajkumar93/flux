// Network Segments overhaul: bugs verified on OpenWrt 25.12.6 (fw4 zone names, empty bridges,
// prefix collisions, dead ports after delete, raw VLAN lockout) + the simplified flows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'svelte/store';
import {
  buildSegmentDeleteOps, buildSegmentWriteOps, collectOwnedSections, extractSegmentsFromUci, isValidZoneName,
  resolveZoneName, segBridgeName, segDeviceSection, validateSegment, type Segment, type UciBundle, type UciOp
} from '../src/lib/segmentsModel';
import { buildOrphanPortsReturnOps, buildReturnPortsOps, buildSegmentVlanAndPortOps, detectSwitchInventory, findOrphanPorts } from '../src/lib/vlanAdapters';
import { applyWithRollback } from '../src/lib/segments';
import { confirmState, revertChanges } from '../src/lib/confirm';
import { createMockRouter } from './helpers/mockRouter';

import { readSource, untr } from './helpers/source';
const read = (p: string) => untr(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const readWizard = () => readSource('src/components/SegmentWizard.svelte');

const baseUci = (): UciBundle => ({
  network: {
    lan: { '.type': 'interface', device: 'br-lan.1', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
    br_dev: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2', 'lan3', 'lan4'] },
    lan_vlan_1: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: ['lan1:u*', 'lan2:u*', 'lan3:u*', 'lan4:u*'] }
  },
  dhcp: {},
  wireless: { radio0: { '.type': 'wifi-device', band: '5g' } },
  firewall: { lan: { '.type': 'zone', name: 'lan', network: ['lan'] }, wan: { '.type': 'zone', name: 'wan', masq: '1', network: ['wan'] } }
});

const seg = (over: Partial<Segment> = {}): Segment => ({
  slug: 'kids', name: 'Kids Room', preset: 'kids', vlanId: 30, gatewayIp: '192.168.30.1', netmask: '255.255.255.0',
  dhcpEnabled: true, dhcpStart: 100, dhcpLimit: 50, dhcpLeasetime: '12h', dhcpDns: '', internetAccess: true,
  interSegment: 'none', routerAdmin: false, wifiIsolate: false, ssids: [], ports: {}, ...over
});

/** Per-port modes as buildSegmentVlanAndPortOps takes them. */
type PortModes = Parameters<typeof buildSegmentVlanAndPortOps>[2];

test('fw4 zone is always an identifier; the display name (with spaces) is stored on the interface', () => {
  const ops = buildSegmentWriteOps(seg(), baseUci(), [], 'br-lan');
  const zone = ops.find((o) => o.config === 'firewall' && o.type === 'zone')!;
  assert.equal(zone.values!.name, 'seg_kids', 'never "Kids Room": fw4 silently skips such zones');
  assert.ok(isValidZoneName(String(zone.values!.name)));
  for (const o of ops.filter((x) => x.config === 'firewall' && x.type === 'forwarding')) {
    assert.ok([o.values!.src, o.values!.dest].includes('seg_kids'), 'forwardings reference the zone identifier');
  }
  for (const o of ops.filter((x) => x.config === 'firewall' && x.type === 'rule')) assert.equal(o.values!.src, 'seg_kids');
  const iface = ops.find((o) => o.config === 'network' && o.name === 'seg_kids')!;
  assert.equal(iface.values!.flux_label, 'Kids Room');
  assert.equal(isValidZoneName('Kids Room'), false);
  // A valid legacy zone name is kept (other rules may reference it); an invalid one is replaced.
  assert.equal(resolveZoneName({ slug: 'kids', zoneName: 'Kids' }), 'Kids');
  assert.equal(resolveZoneName({ slug: 'kids', zoneName: 'Kids Room' }), 'seg_kids');
});

test('Wi-Fi-only segment gets its own bridge (<=15 chars, bridge_empty); adding a VLAN removes it', () => {
  const wifiOnly = seg({ vlanId: null, slug: 'kidsroom123' });
  const ops = buildSegmentWriteOps(wifiOnly, baseUci(), [], 'br-lan');
  const dev = ops.find((o) => o.config === 'network' && o.type === 'device')!;
  assert.equal(dev.name, segDeviceSection('kidsroom123'));
  assert.deepEqual(dev.values, { name: 'brs-kidsroom123', type: 'bridge', bridge_empty: '1' });
  assert.ok(segBridgeName('kidsroom123').length <= 15, 'IFNAMSIZ');
  assert.equal(ops.find((o) => o.name === 'seg_kidsroom123' && o.config === 'network')!.values!.device, 'brs-kidsroom123');

  const uci = baseUci();
  uci.network[segDeviceSection('kids')] = { '.type': 'device', name: 'brs-kids', type: 'bridge', bridge_empty: '1' };
  uci.network.seg_kids = { '.type': 'interface', device: 'brs-kids' };
  const toVlan = buildSegmentWriteOps(seg({ vlanId: 30 }), uci, [], 'br-lan');
  assert.ok(toVlan.some((o) => o.op === 'delete' && o.section === segDeviceSection('kids')));
});

test('ownership is exact: editing/deleting "kids" never touches "kids_room"', () => {
  const uci = baseUci();
  uci.network.seg_kids = { '.type': 'interface', device: 'br-lan.30' };
  uci.network.seg_kids_room = { '.type': 'interface', device: 'br-lan.31' };
  uci.wireless.seg_kids_radio0_1 = { '.type': 'wifi-iface', network: 'seg_kids', ssid: 'Kids' };
  uci.wireless.seg_kids_room_radio0_1 = { '.type': 'wifi-iface', network: 'seg_kids_room', ssid: 'Room' };
  uci.firewall.seg_kids = { '.type': 'zone', name: 'seg_kids' };
  uci.firewall.seg_kids_wan = { '.type': 'forwarding', src: 'seg_kids', dest: 'wan' };
  uci.firewall.seg_kids_room = { '.type': 'zone', name: 'seg_kids_room' };
  uci.firewall.seg_kids_room_wan = { '.type': 'forwarding', src: 'seg_kids_room', dest: 'wan' };
  const owned = collectOwnedSections('kids', uci);
  assert.deepEqual(owned.wireless, ['seg_kids_radio0_1']);
  assert.deepEqual(owned.firewall.sort(), ['seg_kids', 'seg_kids_wan']);
  assert.deepEqual(owned.network, ['seg_kids']);
  const del = buildSegmentDeleteOps('kids', uci).map((o) => o.section);
  assert.ok(!del.some((id) => String(id).startsWith('seg_kids_room')), 'kids_room untouched');
});

test('extract reads the label, keeps valid legacy zones, and flags broken segments for Repair', () => {
  const uci = baseUci();
  uci.network.seg_a = { '.type': 'interface', device: 'br-lan.30', ipaddr: '192.168.30.1', netmask: '255.255.255.0', flux_label: 'Kids Room' };
  uci.firewall.seg_a = { '.type': 'zone', name: 'seg_a' };
  uci.network.seg_b = { '.type': 'interface', device: 'br-lan.40', ipaddr: '192.168.40.1' };
  uci.firewall.seg_b = { '.type': 'zone', name: 'Cameras Area' };            // legacy, invalid
  uci.network.seg_c = { '.type': 'interface', device: 'br-seg_c', ipaddr: '192.168.50.1' }; // legacy Wi-Fi-only, no bridge
  uci.firewall.seg_c = { '.type': 'zone', name: 'Lab' };                     // legacy, valid
  const segs = Object.fromEntries(extractSegmentsFromUci(uci, []).map((x) => [x.slug, x]));
  assert.equal(segs.a.name, 'Kids Room');
  assert.equal(segs.a.needsRepair, undefined);
  assert.match(segs.b.needsRepair ?? '', /invalid/);
  assert.equal(resolveZoneName(segs.b), 'seg_b', 'repair replaces the invalid zone name');
  assert.match(segs.c.needsRepair ?? '', /does not exist/);
  assert.equal(resolveZoneName(segs.c), 'Lab', 'valid legacy name kept on repair');
});

test('deleting a segment returns its untagged ports to the main LAN VLAN', () => {
  const net = {
    ...baseUci().network,
    lan_vlan_1: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: ['lan1:u*', 'lan2:u*'] },
    seg_kids_vlan: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '30', ports: ['lan3:u*', 'lan4:t'] }
  };
  const inv = detectSwitchInventory({}, net);
  const ops = buildReturnPortsOps('kids', inv, 1);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].section, 'lan_vlan_1');
  assert.deepEqual(ops[0].values!.ports, ['lan1:u*', 'lan2:u*', 'lan3:u*'], 'lan3 back on LAN; tagged lan4 stays as-is');
  assert.deepEqual(buildReturnPortsOps('kids', inv, null), [], 'no management VLAN known -> no guess');
  assert.deepEqual(buildReturnPortsOps('other', inv, 1), []);
});

test('validation: name length/characters, Linux device-name limit, unusable network warning', () => {
  const ctx = {
    uci: baseUci(), vlanRows: [], radios: [], hasSwitchVlan: true, mgmtVlanId: 1, mgmtIfaceName: 'lan',
    mgmtUntaggedPorts: ['lan1'], isEdit: false, existingSegments: [], bridgeDevice: 'br-lan'
  };
  assert.match(validateSegment(seg({ name: 'x'.repeat(12) }), ctx).errors.join(), /at most 11/);
  assert.deepEqual(validateSegment(seg({ name: 'x'.repeat(11) }), ctx).errors, []);
  assert.match(validateSegment(seg({ name: 'bad\u0007name' }), ctx).errors.join(), /invalid characters/);
  assert.match(validateSegment(seg({ vlanId: 30 }), { ...ctx, bridgeDevice: 'br-lan-trunk1' }).errors.join(), /15-character/);
  assert.deepEqual(validateSegment(seg(), ctx).errors, []);
  assert.match(validateSegment(seg(), ctx).warnings.join(), /no device can join/);
});

test('segment applies: router rollback timer outlasts the on-screen countdown', async () => {
  const router = createMockRouter();
  try {
    await applyWithRollback('Create Kids segment', 60);
    const apply = router.calls.find((c) => c.object === 'uci' && c.method === 'apply');
    assert.deepEqual(apply?.params, { rollback: true, timeout: 80 });
    assert.equal(get(confirmState).totalSeconds, 50);
    await revertChanges();
  } finally {
    router.restore();
  }
  for (const f of ['src/screens/Segments.svelte', 'src/components/SegmentWizard.svelte', 'src/components/SegmentMigrationModal.svelte']) {
    assert.doesNotMatch(readSource(f), /applyWithRollback\([^)]*, 30,/, `${f}: no 30 s router timers left`);
  }
});

test('Local Network: raw VLAN editor gone, read-only port map + link to Network Segments', () => {
  const lanSvelte = readSource('src/screens/Lan.svelte');
  assert.doesNotMatch(lanSvelte, /addBridgeVlan|Add VLAN<\/button>/);
  assert.match(lanSvelte, /<SegmentPortMap\s+mode="matrix"/);
  assert.match(lanSvelte, /go\('network-segments'\)/);
  assert.doesNotMatch(read('src/lib/lan.ts'), /export async function addBridgeVlan/);
});

test('wizard: 3 steps, no discard on backdrop tap, Next blocked by the current step errors', () => {
  const w = readWizard();
  assert.match(w, /const STEPS = \['Purpose', 'Connect', 'Review'\] as const;/);
  assert.match(w, /<div class="sw-backdrop" role="presentation" use:portal use:closing>/);
  assert.match(w, /disabled=\{stepErrors\.length > 0\}\s*title=\{stepErrors\[0\] \|\| ''\}\s*onclick=\{\(\) => step\+\+\}/);
  // Why Next is disabled is visible next to it (the list itself is below the fold).
  assert.match(w, /class="btn ghost sw-why"/);
  assert.match(w, /things to fix/);
  // The button scrolls to the list: the class it looks for is on it.
  assert.match(w, /querySelector\('\.sw-errors'\)/);
  assert.match(w, /<Notice class="[^"]*\bsw-errors\b/);
  assert.match(w, /<summary>Network settings \(VLAN, IP range, DHCP\)/);
  assert.match(w, /<summary>Access rules/);
  assert.match(w, /bridgeDevice: \w+\.inventory\.vlanNetdev/);
  assert.doesNotMatch(w, /Advanced: internal ID/, 'internal ID is not shown');
  assert.match(w, /maxlength=\{SEGMENT_NAME_MAX\}/);
  assert.match(w, /Maximum \{SEGMENT_NAME_MAX\} characters reached/);
  assert.match(w, /form\.name = val\.slice\(0, SEGMENT_NAME_MAX\);/, 'paste is capped too');
  const segs = readSource('src/screens/Segments.svelte');
  assert.match(segs, /buildReturnPortsOps\(deleteTarget\.slug, (\w+)\.inventory, \1\.mgmtVlanId\)/);
  assert.match(segs, /async function repairSegment/);
  assert.match(segs, /\{#if !\$session\.readOnly\}\s*<div class="seg-card-actions">/);
});

test('segment edits survive rpcd NOT_FOUND on deletes of already-absent options', async () => {
  const { stageUciOps } = await import('../src/lib/segments');
  const base: Segment = {
    slug: 'cam', name: 'Cam', preset: 'cameras', vlanId: 40, gatewayIp: '192.168.41.1', netmask: '255.255.255.0',
    dhcpEnabled: true, dhcpStart: 100, dhcpLimit: 150, dhcpLeasetime: '12h', dhcpDns: '',
    ssids: [], ports: { lan3: 'untagged' }, internet: false, lanAccess: 'one-way', adminAccess: false
  } as unknown as Segment;
  const uci: UciBundle = {
    network: { seg_cam: { '.type': 'interface', device: 'br-lan.40', proto: 'static', ipaddr: '192.168.41.1', netmask: '255.255.255.0' } },
    dhcp: { seg_cam: { '.type': 'dhcp', interface: 'seg_cam', start: '100', limit: '150', leasetime: '12h' } },
    wireless: {}, firewall: { seg_cam: { '.type': 'zone', name: 'seg_cam', network: 'seg_cam' } }
  } as UciBundle;
  const ops = buildSegmentWriteOps(base, uci, [], 'br-lan');
  assert.equal(ops.some((o) => o.op === 'delete' && o.option === 'dhcp_option'), false, 'no delete of an option that is not set');
  const withDns = buildSegmentWriteOps(base, { ...uci, dhcp: { seg_cam: { ...uci.dhcp.seg_cam, dhcp_option: ['6,1.1.1.1'] } } } as UciBundle, [], 'br-lan');
  assert.ok(withDns.some((o) => o.op === 'delete' && o.option === 'dhcp_option'), 'clearing custom DNS still deletes it');

  const router = createMockRouter({ uci: { dhcp: { seg_cam: { '.type': 'dhcp' } } } });
  try {
    await stageUciOps([{ op: 'delete', config: 'dhcp', section: 'seg_cam', option: 'dhcp_option' } as UciOp]); // must not throw
    // Any other failure still aborts staging.
    router.handlers['uci.set'] = () => ({ __ubusStatus: 4 });
    await assert.rejects(() => stageUciOps([{ op: 'set', config: 'dhcp', section: 'seg_cam', values: { start: '50' } } as UciOp]));
  } finally {
    router.restore();
  }
});

test('editing a segment: a port switched Off (or to Trunk) goes back to the main LAN, one write per VLAN', () => {
  const net = {
    ...baseUci().network,
    lan_vlan_1: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: ['lan1:u*', 'lan2:u*', 'lan4:u*'] },
    seg_cam_vlan: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '40', ports: ['lan3:u*'] }
  };
  const inv = detectSwitchInventory({}, net);
  // Seen on hardware: lan3 -> Off, lan4 -> Direct left lan3 in no VLAN at all.
  const ops = buildSegmentVlanAndPortOps('cam', 40, { lan3: 'off', lan4: 'untagged' } as PortModes, inv, 1);
  const lan1Writes = ops.filter((o) => o.section === 'lan_vlan_1');
  assert.equal(lan1Writes.length, 1, 'VLAN 1 written once (lan4 out + lan3 back merged)');
  assert.deepEqual(lan1Writes[0].values!.ports, ['lan1:u*', 'lan2:u*', 'lan3:u*']);
  const mine = ops.filter((o) => o.section === 'seg_cam_vlan');
  assert.deepEqual(mine.at(-1)!.values!.ports, ['lan4:u*']);

  // Untagged -> Trunk also frees the untagged membership.
  const trunk = buildSegmentVlanAndPortOps('cam', 40, { lan3: 'tagged' } as PortModes, inv, 1);
  assert.deepEqual(trunk.find((o) => o.section === 'lan_vlan_1')!.values!.ports, ['lan1:u*', 'lan2:u*', 'lan4:u*', 'lan3:u*']);
  // Unknown management VLAN -> no guessing.
  assert.equal(buildSegmentVlanAndPortOps('cam', 40, { lan3: 'off' } as PortModes, inv, null).some((o) => o.section === 'lan_vlan_1'), false);
});

test('ports in no VLAN at all are detected and can be returned to the main LAN; trunk-only ports are fine', () => {
  const net = {
    ...baseUci().network,
    br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2', 'lan3', 'lan4'] },
    lan_vlan_1: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: ['lan1:u*', 'lan2:u*'] },
    seg_cam_vlan: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '40', ports: ['lan4:t'] }
  };
  const inv = detectSwitchInventory({}, net);
  assert.deepEqual(findOrphanPorts(inv), ['lan3']);
  const ops = buildOrphanPortsReturnOps(inv, 1);
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0].values!.ports, ['lan1:u*', 'lan2:u*', 'lan3:u*']);
  assert.deepEqual(buildOrphanPortsReturnOps(inv, null), []);
  // Before VLAN mode (flat bridge) nothing is an orphan.
  assert.deepEqual(findOrphanPorts(detectSwitchInventory({}, { br: net.br, lan: { '.type': 'interface', device: 'br-lan' } })), []);
  assert.match(read('src/components/segments/SegmentPortsPanel.svelte'), /Return to Main LAN/);
});

test('port picker knows which wired devices sit behind each port (to warn before moving them)', async () => {
  const { mapPortDevices } = await import('../src/lib/segments');
  // Shape recorded from flux.clients get on 25.12.6 (laptop on lan1, Adopted AP on lan2).
  const clients = {
    available: true,
    neighbors: [
      { ip: '192.168.1.172', mac: '80:CA:52:FD:54:6B', dev: 'br-lan.1', nud: 'reachable' },
      { ip: '192.168.1.2', mac: '48:8C:78:8A:E4:79', dev: 'br-lan.1', nud: 'stale' }
    ],
    fdb: [
      { mac: '48:8C:78:3F:23:A9', dev: 'lan1', master: 'br-lan', local: true },
      { mac: '80:CA:52:FD:54:6B', dev: 'lan1', master: 'br-lan', local: false },
      { mac: '80:CA:52:FD:54:6B', dev: 'lan1', master: '', local: false },
      { mac: '48:8C:78:8A:E4:79', dev: 'lan2', master: 'br-lan', local: false },
      { mac: '48:8C:78:3F:23:AB', dev: 'phy1-ap0', master: 'br-lan', local: true }
    ]
  };
  const m = mapPortDevices(clients, 'br-lan', ['lan1', 'lan2', 'lan3'], { '48:8C:78:8A:E4:79': { name: 'monitored-ap' } });
  assert.deepEqual(m.lan1, [{ mac: '80:ca:52:fd:54:6b', ip: '192.168.1.172', name: '' }]);
  assert.deepEqual(m.lan2, [{ mac: '48:8c:78:8a:e4:79', ip: '192.168.1.2', name: 'monitored-ap' }]);
  assert.equal(m.lan3, undefined);
  assert.deepEqual(mapPortDevices({ available: false }, 'br-lan', ['lan1']), {});
  const w = readWizard();
  assert.doesNotMatch(w, /port your browser uses is locked/, 'no false safety claim');
  assert.match(w, /These devices will lose the Main LAN/);
});

test('HW-119: a DNS server or lease time that dnsmasq cannot read is refused in the segment wizard', () => {
  const ctx = {
    uci: baseUci(), vlanRows: [], radios: [], hasSwitchVlan: true, mgmtVlanId: 1, mgmtIfaceName: 'lan',
    mgmtUntaggedPorts: ['lan1'], isEdit: false, existingSegments: [], bridgeDevice: 'br-lan'
  };
  const errors = (over: Parameters<typeof seg>[0]) => validateSegment(seg({ dhcpEnabled: true, ...over }), ctx).errors.join();
  for (const dhcpDns of ['dns.example', '1.1.1.1, 1.2.3', 'fd00::53']) assert.match(errors({ dhcpDns }), /DHCP DNS .* is not an IPv4 address/, dhcpDns);
  assert.match(errors({ dhcpLeasetime: 'soon' }), /DHCP lease duration/);
  assert.equal(errors({ dhcpDns: '1.1.1.1,9.9.9.9', dhcpLeasetime: '7d' }), '');
  assert.equal(errors({ dhcpEnabled: false, dhcpDns: 'x', dhcpLeasetime: 'soon' }), '', 'not written while DHCP is off');
});
