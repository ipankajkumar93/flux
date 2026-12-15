import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectSwitchInventory, SwconfigVlanAdapter } from '../src/lib/vlanAdapters';

// OpenWrt 25.12 default network config on a swconfig board (UNVERIFIED on hardware: from the standard
// layout, the user has no swconfig device): br-lan bridges the CPU VLAN netdev eth0.1, WAN on eth0.2.
const network = {
  br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['eth0.1'] },
  lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
  wan: { '.type': 'interface', device: 'eth0.2', proto: 'dhcp' },
  wan6: { '.type': 'interface', device: 'eth0.2', proto: 'dhcpv6' },
  sw: { '.type': 'switch', name: 'switch0', reset: '1', enable_vlan: '1' },
  v1: { '.type': 'switch_vlan', device: 'switch0', vlan: '1', ports: '2 3 4 5 0t' },
  v2: { '.type': 'switch_vlan', device: 'switch0', vlan: '2', ports: '1 0t' }
};

// Regression (Phase 3, C-38/C-39/C-40 High, 2026-12-15).
test('swconfig 25.12 layout: segments use the CPU VLAN netdev, management VLAN is found, WAN ports are not LAN ports', () => {
  const inv = detectSwitchInventory({}, network);
  assert.equal(inv.model, 'swconfig');
  assert.equal(inv.vlanNetdev, 'eth0', 'C-38: segment interfaces go on eth0.N, not br-lan.N');
  assert.equal(inv.mgmtVlanId, 1, 'C-39: management VLAN resolved through the bridge port eth0.1');
  assert.equal(inv.cpuPort, '0');
  assert.deepEqual(inv.lanPorts, ['2', '3', '4', '5'], 'C-40: WAN port 1 and CPU port 0 are not offered');
});

test('legacy layout (lan.ifname eth0.1) still resolves the same way', () => {
  const inv = detectSwitchInventory({}, {
    ...network,
    br: undefined,
    lan: { '.type': 'interface', ifname: 'eth0.1', proto: 'static' }
  } as Record<string, unknown>);
  assert.equal(inv.vlanNetdev, 'eth0');
  assert.equal(inv.mgmtVlanId, 1);
});

// C-40: rewriting a row (e.g. moving a port out of it) must keep that row's own CPU tag. A WAN row on
// CPU port 6 was rewritten with the LAN CPU port (0t), breaking WAN.
test('rewriting a switch_vlan row keeps its own CPU port tag', () => {
  const inv = { ...detectSwitchInventory({}, network), cpuPorts: ['0', '6'] };
  const ops = SwconfigVlanAdapter.writeVlanOps('v2', 2, { '1': 'untagged', '6': 'tagged' }, inv);
  assert.equal((ops[0] as { values: { ports: string } }).values.ports.split(' ').sort().join(' '), '1 6t');
  const fresh = SwconfigVlanAdapter.writeVlanOps('seg_cams_vlan', 30, { '4': 'untagged' }, inv);
  assert.equal((fresh[0] as { values: { ports: string } }).values.ports, '0t 4', 'a new row gets the main CPU port');
});

test('segment screens build interface names from vlanNetdev', () => {
  for (const f of ['src/screens/Segments.svelte', 'src/components/SegmentWizard.svelte']) {
    const src = readFileSync(join(process.cwd(), f), 'utf8');
    assert.doesNotMatch(src, /buildSegmentWriteOps\([^)]*inventory\.bridgeDevice\)/, f);
  }
});
