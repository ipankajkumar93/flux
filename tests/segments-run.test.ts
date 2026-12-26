// Network Segments page actions split out in U-R5l. Lockout path: each action refuses to run over other
// staged edits (C-44), stages from a fresh read (C-48), applies with the 60 s rollback, and reverts the
// staged configs when anything after staging fails. Fake router deps record the order of calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { UciBundle } from '../src/lib/segmentsModel';
import type { Segment } from '../src/lib/segmentsModel';
import { detectSwitchInventory } from '../src/lib/vlanAdapters';
import {
  deleteSegment,
  disableVlanMode,
  repairSegment,
  returnOrphanPorts,
  SEGMENT_ROLLBACK_SEC,
  type SegmentsDeps
} from '../src/lib/segmentsRun';
import {
  assignedPortTags,
  dhcpText,
  orphanPortsText,
  policySummary,
  portModeLabel,
  QUICK_TEMPLATES
} from '../src/lib/segmentsView';

const net = {
  lan: { '.type': 'interface', device: 'br-lan.1', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
  br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2', 'lan3', 'lan4'] },
  lan_vlan_1: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: ['lan1:u*', 'lan2:u*'] },
  seg_kids_vlan: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '30', ports: ['lan4:u*'] }
};
const uci = (): UciBundle =>
  ({
    network: {
      ...net,
      seg_kids: {
        '.type': 'interface',
        device: 'br-lan.30',
        proto: 'static',
        ipaddr: '192.168.30.1',
        netmask: '255.255.255.0'
      }
    },
    dhcp: { seg_kids: { '.type': 'dhcp', interface: 'seg_kids', start: '100', limit: '50' } },
    wireless: {},
    firewall: { seg_kids_zone: { '.type': 'zone', name: 'seg_kids', network: ['seg_kids'] } }
  }) as unknown as UciBundle;

const seg = (over: Partial<Segment> = {}): Segment => ({
  slug: 'kids',
  name: 'Kids Room',
  preset: 'kids',
  vlanId: 30,
  gatewayIp: '192.168.30.1',
  netmask: '255.255.255.0',
  dhcpEnabled: true,
  dhcpStart: 100,
  dhcpLimit: 50,
  dhcpLeasetime: '12h',
  dhcpDns: '',
  internetAccess: true,
  interSegment: 'none',
  routerAdmin: false,
  wifiIsolate: false,
  ssids: [],
  ports: { lan4: 'untagged' },
  ...over
});

function fakeDeps(over: Partial<Record<keyof SegmentsDeps, unknown>> = {}) {
  const calls: string[] = [];
  const toasts: string[] = [];
  let rollback: { onKeep?: () => void; onRevert?: () => void } = {};
  const inventory = detectSwitchInventory({}, net);
  const t = Object.assign((m: string) => void toasts.push(`ok:${m}`), {
    error: (m: string) => void toasts.push(`error:${m}`),
    warn: (m: string) => void toasts.push(`warn:${m}`),
    info: (m: string) => void toasts.push(`info:${m}`)
  });
  const deps = {
    ensureNoOtherStagedChanges: async () => void calls.push('guard'),
    loadSegmentsSnapshot: async () => {
      calls.push('read');
      return { inventory, mgmtVlanId: 1, uci: uci(), segments: [seg()] };
    },
    stageUciOps: async (ops: unknown[]) => void calls.push(`stage:${ops.length}`),
    applyWithRollback: async (label: string, sec: number, opts: typeof rollback) => {
      calls.push(`apply:${label}:${sec}`);
      rollback = opts;
    },
    discardSegmentStagedChanges: async () => void calls.push('discard'),
    toast: t,
    ...over
  };
  return { deps: deps as unknown as SegmentsDeps, calls, toasts, rollback: () => rollback, inventory };
}

test('return unused ports: guard, fresh read, stage, 60 s rollback; revert refreshes and warns', async () => {
  const f = fakeDeps();
  let changed = 0;
  assert.equal(await returnOrphanPorts(() => changed++, f.deps), true);
  assert.deepEqual(f.calls, ['guard', 'read', 'stage:1', 'apply:Return unused ports to Main LAN:60']);
  assert.equal(SEGMENT_ROLLBACK_SEC, 60);
  f.rollback().onRevert!();
  f.rollback().onKeep!();
  assert.equal(changed, 2);
  assert.deepEqual(f.toasts, ['warn:Port change reverted automatically.']);
});

test('return unused ports: no main LAN VLAN → nothing staged; other staged edits → refused before any read', async () => {
  const noMgmt = fakeDeps();
  (noMgmt.deps as { loadSegmentsSnapshot: unknown }).loadSegmentsSnapshot = async () => {
    noMgmt.calls.push('read');
    return { inventory: noMgmt.inventory, mgmtVlanId: null, uci: uci(), segments: [] };
  };
  assert.equal(await returnOrphanPorts(() => {}, noMgmt.deps), false);
  assert.deepEqual(noMgmt.calls, ['guard', 'read']);
  assert.match(noMgmt.toasts[0]!, /^error:Could not find the main LAN VLAN/);

  const busy = fakeDeps({
    ensureNoOtherStagedChanges: async () => {
      throw new Error('LuCI has unsaved changes in network');
    }
  });
  assert.equal(await returnOrphanPorts(() => {}, busy.deps), false);
  assert.deepEqual(busy.calls, [], 'no read, no stage, and no discard of someone else’s edits');
  assert.deepEqual(busy.toasts, ['error:LuCI has unsaved changes in network']);
});

test('a failure after staging reverts the staged segment configs', async () => {
  const f = fakeDeps({
    applyWithRollback: async () => {
      throw new Error('apply timed out');
    }
  });
  assert.equal(await deleteSegment(seg(), () => {}, f.deps), false);
  assert.equal(f.calls.at(-1), 'discard');
  assert.deepEqual(f.toasts, ['error:apply timed out']);

  const s = fakeDeps({
    stageUciOps: async () => {
      throw new Error('');
    }
  });
  assert.equal(await repairSegment(seg(), () => {}, s.deps), false);
  assert.equal(s.calls.at(-1), 'discard');
  assert.deepEqual(s.toasts, ['error:Could not repair this network.']);
});

test('delete returns its ports to the main LAN and removes its sections, from a fresh read', async () => {
  const staged: { section?: string; op: string }[][] = [];
  const f = fakeDeps({
    stageUciOps: async (ops: { section?: string; op: string }[]) => void staged.push(ops)
  });
  assert.equal(await deleteSegment(seg(), () => {}, f.deps), true);
  const ops = staged[0]!;
  assert.ok(
    ops.some((o) => o.section === 'lan_vlan_1'),
    'lan4 goes back to VLAN 1'
  );
  assert.ok(ops.some((o) => o.op === 'delete' && o.section === 'seg_kids'));
  assert.deepEqual(f.calls.slice(0, 2), ['guard', 'read']);
  assert.match(f.calls.at(-1)!, /^apply:Remove Kids Room network:60$/);
  assert.deepEqual(f.toasts, ['info:Removing Kids Room — confirming connectivity…']);
  f.rollback().onRevert!();
  assert.equal(f.toasts.at(-1), 'warn:Segment removal reverted automatically.');
});

test('repair refuses a segment that is gone from the router; nothing is staged', async () => {
  const f = fakeDeps();
  assert.equal(await repairSegment(seg({ slug: 'gone', name: 'Old' }), () => {}, f.deps), false);
  assert.deepEqual(f.calls, ['guard', 'read']);
  assert.deepEqual(f.toasts, ['error:Old no longer exists on the router.']);
});

test('disable VLAN mode: nothing to undo on this layout → nothing touched', async () => {
  const f = fakeDeps();
  assert.equal(await disableVlanMode(f.inventory, () => {}, f.deps), 'nothing');
  assert.deepEqual(f.calls, []);
});

test('display helpers', () => {
  assert.equal(QUICK_TEMPLATES.length, 6);
  assert.equal(policySummary({ interSegment: 'full' }), 'Two-way LAN');
  assert.equal(policySummary({ interSegment: 'lan_to_seg' }), 'One-way LAN');
  assert.equal(policySummary({ interSegment: 'none' }), 'Isolated');
  assert.deepEqual(assignedPortTags({ ports: { lan1: 'untagged', lan2: 'tagged', lan3: 'off' } }), [
    'LAN1 (Direct)',
    'LAN2 (Trunk)'
  ]);
  assert.equal(dhcpText({ dhcpEnabled: true, dhcpStart: 100, dhcpLimit: 50 }), 'DHCP .100–.149');
  assert.equal(dhcpText({ dhcpEnabled: false, dhcpStart: 100, dhcpLimit: 50 }), 'DHCP Off');
  assert.equal(orphanPortsText(['lan3']), 'LAN3 is not on any network.');
  assert.equal(orphanPortsText(['lan3', 'lan4']), 'LAN3, LAN4 are not on any network.');
  const inv = detectSwitchInventory({}, net);
  assert.match(portModeLabel(inv, 1), /^DSA · .* · VLAN Mode Active \(VLAN 1\)$/);
});
