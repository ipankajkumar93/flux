import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildSegmentWriteOps,
  validateSegment,
  suggestFreeSubnet,
  extractSegmentsFromUci,
  type Segment,
  type UciBundle
} from '../src/lib/segmentsModel';
import { buildEnableVlanModeOps, detectSwitchInventory } from '../src/lib/vlanAdapters';
import { ensureNoOtherStagedChanges, loadSegmentsSnapshot } from '../src/lib/segments';
import { portTier } from '../src/lib/portView';
import { createMockRouter, ubusError } from './helpers/mockRouter';

import { readSource } from './helpers/source';
import { fixture } from './helpers/fixture';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
// The wizard is split (U-R5d): read it with its parts and the lib files that took its logic.
const readWizard = () => readSource('src/components/SegmentWizard.svelte');

const seg: Segment = {
  slug: 'cams',
  name: 'Cameras',
  preset: 'iot',
  vlanId: 30,
  gatewayIp: '192.168.30.1',
  netmask: '255.255.255.0',
  dhcpEnabled: true,
  dhcpStart: 100,
  dhcpLimit: 100,
  dhcpLeasetime: '12h',
  dhcpDns: '',
  internetAccess: true,
  interSegment: 'none',
  routerAdmin: false,
  wifiIsolate: false,
  ssids: [],
  ports: {}
};
const baseUci = (): UciBundle => ({
  network: {
    lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
    wan: { '.type': 'interface', device: 'wan', proto: 'dhcp' }
  },
  dhcp: {},
  wireless: {},
  firewall: {}
});
const ctx = (uci: UciBundle, over: Record<string, unknown> = {}) => ({
  uci,
  vlanRows: [],
  radios: [],
  hasSwitchVlan: true,
  mgmtVlanId: 1,
  mgmtIfaceName: 'lan',
  mgmtUntaggedPorts: ['lan1'],
  isEdit: false,
  existingSegments: [],
  ...over
});

// C-44: never silently drop other screens' staged edits.
test('C-44 ensureNoOtherStagedChanges refuses when anything is staged, passes when clean', async () => {
  const dirty = createMockRouter({ changes: { system: [['set', 'cfg1', 'hostname', 'x']] } });
  try {
    await assert.rejects(() => ensureNoOtherStagedChanges(), /staged|waiting/i);
  } finally {
    dirty.restore();
  }
  const clean = createMockRouter({});
  try {
    await ensureNoOtherStagedChanges();
  } finally {
    clean.restore();
  }
});

test('C-44 segment actions use the staged-changes guard instead of a silent revert', () => {
  const screen = readSource('src/screens/Segments.svelte');
  const mig = read('src/components/SegmentMigrationModal.svelte');
  assert.match(screen, /ensureNoOtherStagedChanges\(\)/);
  assert.match(mig, /ensureNoOtherStagedChanges\(\)/);
  assert.doesNotMatch(
    screen.replace(/catch[\s\S]*?\n {4}\}/g, ''),
    /try \{\s*await discardSegmentStagedChanges\(\);\s*(const|await stageUciOps)/
  );
});

// C-45: onRevert refreshes the list.
test('C-45 delete onRevert refreshes the segment list', () => {
  const screen = readSource('src/screens/Segments.svelte');
  assert.match(screen, /Segment removal reverted automatically\.'\);\s*onChanged\(\)/);
  assert.match(screen, /const refreshLater = \(\) => void refresh\(\);/);
  assert.match(screen, /deleteSegment\(deleteTarget, refreshLater\)/);
});

// C-46: runtime subnets (DHCP WAN etc.) count for overlap checks.
test('C-46 validateSegment and suggestFreeSubnet see runtime-only subnets', () => {
  const uci = baseUci();
  const dump = fixture({ interface: [{ interface: 'wwan', 'ipv4-address': [{ address: '192.168.30.77', mask: 24 }] }] });
  assert.equal(
    validateSegment(seg, ctx(uci)).errors.some((e) => /overlaps/.test(e)),
    false,
    'invisible without dump'
  );
  assert.equal(
    validateSegment(seg, ctx(uci, { ifaceDump: dump })).errors.some((e) => /overlaps/.test(e)),
    true
  );
  const free = suggestFreeSubnet(uci, 10, fixture({ interface: [{ interface: 'wwan', 'ipv4-address': [{ address: '192.168.2.9', mask: 24 }] }] }));
  assert.notEqual(free.split('.').slice(0, 3).join('.'), '192.168.2');
});

test('C-46 snapshot exposes ifaceDump and the wizard passes it through', async () => {
  const router = createMockRouter({
    uci: { network: baseUci().network, dhcp: {}, wireless: {}, firewall: {} },
    handlers: {
      'network.interface.dump': () => (fixture({ interface: [{ interface: 'wwan', 'ipv4-address': [{ address: '10.1.1.2', mask: 24 }] }] }))
    }
  });
  try {
    const snap = await loadSegmentsSnapshot();
    assert.equal((snap.ifaceDump.interface ?? []).length, 1);
  } finally {
    router.restore();
  }
  const wiz = readWizard();
  assert.match(wiz, /suggestFreeSubnet\(snapshot\.uci, oct, snapshot\.ifaceDump\)/);
  assert.match(wiz, /ifaceDump: \w+\.ifaceDump/);
});

// C-47: existing owned sections are `set`, so options set elsewhere survive.
test('C-47 editing keeps existing wifi-iface and firewall sections (set, not delete+add)', () => {
  const uci = baseUci();
  uci.wireless = {
    seg_cams_radio0_1: {
      '.type': 'wifi-iface',
      device: 'radio0',
      network: 'seg_cams',
      ssid: 'Old',
      ft_psk_generate_local: '1'
    }
  };
  uci.firewall = {
    seg_cams: { '.type': 'zone', name: 'seg_cams', network: ['seg_cams'], masq: '1' },
    seg_cams_dhcp: { '.type': 'rule', name: 'x' }
  };
  const s: Segment = {
    ...seg,
    ssids: [
      {
        ssid: 'New',
        encryption: 'sae-mixed',
        key: 'password123',
        radios: ['radio0'],
        hidden: false,
        isolate: false,
        ieee80211w: '1'
      }
    ]
  };
  const ops = buildSegmentWriteOps(s, uci, []);
  assert.equal(
    ops.some((o) => o.op === 'delete' && o.config === 'wireless'),
    false
  );
  assert.equal(
    ops.some((o) => o.op === 'delete' && o.config === 'firewall' && o.section === 'seg_cams'),
    false
  );
  assert.ok(ops.some((o) => o.op === 'set' && o.config === 'wireless' && o.section === 'seg_cams_radio0_1'));
  assert.ok(ops.some((o) => o.op === 'set' && o.config === 'firewall' && o.section === 'seg_cams'));
  assert.ok(ops.some((o) => o.op === 'add' && o.config === 'firewall' && o.name === 'seg_cams_wan'));
});

test('C-47 removed SSIDs and now-unwanted firewall sections are still deleted', () => {
  const uci = baseUci();
  uci.wireless = { cfg123: { '.type': 'wifi-iface', device: 'radio0', network: 'seg_cams', ssid: 'Old' } };
  uci.firewall = {
    seg_cams: { '.type': 'zone', name: 'seg_cams' },
    seg_cams_wan: { '.type': 'forwarding', src: 'seg_cams', dest: 'wan' }
  };
  const ops = buildSegmentWriteOps({ ...seg, internetAccess: false }, uci, []);
  assert.ok(ops.some((o) => o.op === 'delete' && o.config === 'wireless' && o.section === 'cfg123'));
  assert.ok(ops.some((o) => o.op === 'delete' && o.config === 'firewall' && o.section === 'seg_cams_wan'));
});

// C-48: ops come from a fresh read, not the page-open snapshot.
test('C-48 repair/delete/return-ports and the wizard re-read the router before staging', () => {
  const screen = readSource('src/screens/Segments.svelte');
  const wiz = readWizard();
  assert.ok((screen.match(/await (deps\.)?loadSegmentsSnapshot\(/g) ?? []).length >= 4, 'refresh + 3 actions re-read');
  assert.match(wiz, /await (deps\.)?loadSegmentsSnapshot\(/);
});

// C-49: editing the segment you are connected through, same VLAN.
test('C-49 editing a segment on the management VLAN is allowed when its VLAN is unchanged', () => {
  const uci = baseUci();
  const row = { sectionId: 'seg_cams_vlan', vlan: 30, ports: {}, managed: true };
  const edit = ctx(uci, { mgmtVlanId: 30, isEdit: true, vlanRows: [row], existingSegments: [seg] });
  assert.equal(
    validateSegment(seg, edit).errors.some((e) => /management session/.test(e)),
    false
  );
  assert.equal(
    validateSegment({ ...seg, vlanId: 30 }, ctx(uci, { mgmtVlanId: 30 })).errors.some((e) =>
      /management session/.test(e)
    ),
    true,
    'new segment still refused'
  );
  assert.equal(
    validateSegment(
      { ...seg, vlanId: 31 },
      ctx(uci, { mgmtVlanId: 31, isEdit: true, vlanRows: [row], existingSegments: [seg] })
    ).errors.some((e) => /management session/.test(e)),
    true,
    'moving onto the management VLAN is still refused'
  );
});

// C-50: DHCP pool must fit the subnet; other br-lan interfaces move with the migration.
test('C-50 DHCP start+limit must fit inside the subnet', () => {
  const uci = baseUci();
  const small = { ...seg, gatewayIp: '192.168.30.1', netmask: '255.255.255.192', dhcpStart: 50, dhcpLimit: 50 };
  assert.equal(
    validateSegment(small, ctx(uci)).errors.some((e) => /DHCP/.test(e) && /subnet/i.test(e)),
    true
  );
  assert.equal(
    validateSegment({ ...small, dhcpStart: 10, dhcpLimit: 20 }, ctx(uci)).errors.some(
      (e) => /subnet/i.test(e) && /DHCP/.test(e)
    ),
    false
  );
});

test('C-50 enabling VLAN mode also moves other interfaces on the flat bridge', () => {
  const net = {
    dev: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'] },
    lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1' },
    cam: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.9.1' }
  };
  const ops = buildEnableVlanModeOps(detectSwitchInventory({}, net));
  assert.ok(
    ops.some((o) => o.op === 'set' && o.section === 'cam' && (o.values as { device?: string }).device === 'br-lan.1')
  );
});

test('C-50 a failed network read is an error, not "no segments"', async () => {
  const router = createMockRouter({
    uci: { dhcp: {}, wireless: {}, firewall: {} },
    handlers: { 'uci.get': (p) => (p.config === 'network' ? ubusError(2) : { values: {} }) }
  });
  try {
    await assert.rejects(() => loadSegmentsSnapshot());
  } finally {
    router.restore();
  }
});

// C-51
test('C-51 unknown link speed is not painted as 1G; hardcoded colour and dead export are gone', () => {
  assert.notEqual(portTier(true, null).cls, 't-1g');
  assert.notEqual(portTier(true, 0).cls, 't-1g');
  assert.doesNotMatch(read('src/components/PortRack.svelte'), /#c89b4b/);
  assert.doesNotMatch(read('src/lib/segments.ts'), /reloadFirewallOnly/);
});

test('C-51 forwarding zones follow the actual lan/wan zones', () => {
  const uci = baseUci();
  uci.firewall = {
    z1: { '.type': 'zone', name: 'home', network: ['lan'], input: 'ACCEPT' },
    z2: { '.type': 'zone', name: 'internet', network: ['wan'], masq: '1' }
  };
  const ops = buildSegmentWriteOps({ ...seg, interSegment: 'full' }, uci, []);
  const fwd = ops.filter((o) => o.type === 'forwarding').map((o) => o.values as { src?: string; dest?: string });
  assert.ok(fwd.some((v) => v.src === 'seg_cams' && v.dest === 'internet'));
  assert.ok(fwd.some((v) => v.src === 'home' && v.dest === 'seg_cams'));
  const built: UciBundle = {
    ...uci,
    network: { ...uci.network, seg_cams: { '.type': 'interface', device: 'br-lan.30', ipaddr: '192.168.30.1' } }
  };
  built.firewall = {
    ...uci.firewall,
    seg_cams: { '.type': 'zone', name: 'seg_cams' },
    seg_cams_wan: { '.type': 'forwarding', src: 'seg_cams', dest: 'internet' }
  };
  assert.equal(extractSegmentsFromUci(built, [])[0]?.internetAccess, true);
});
