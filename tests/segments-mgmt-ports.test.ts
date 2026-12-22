import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSegment, type Segment } from '../src/lib/segmentsModel';
import { detectSwitchInventory } from '../src/lib/vlanAdapters';

const uci = {
  network: {
    cfg_br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2', 'lan3'] },
    lan: { '.type': 'interface', device: 'br-lan.1', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
    lan_vlan_1: { '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: ['lan1:u*', 'lan2:u*', 'lan3:t'] }
  },
  dhcp: { lan: { '.type': 'dhcp' } },
  wireless: { radio0: { '.type': 'wifi-device', band: '5g' } },
  firewall: { lan: { '.type': 'zone', name: 'lan' } }
};
const inv = detectSwitchInventory({}, uci.network);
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
  internetAccess: false,
  interSegment: 'lan_to_seg',
  routerAdmin: false,
  wifiIsolate: true,
  ssids: [],
  ports: {}
};
const ctx = {
  uci,
  vlanRows: inv.vlanRows,
  radios: [],
  hasSwitchVlan: true,
  mgmtVlanId: 1,
  mgmtIfaceName: 'lan',
  mgmtUntaggedPorts: ['lan1', 'lan2'],
  isEdit: false,
  existingSegments: []
};

// Regression (Phase 3, C-42 High, 2026-12-15): the "last management port" check ran per port, so moving
// lan1 and lan2 together (the only untagged management ports) passed and left no wired management port.
test('a segment cannot take every untagged management port at once', () => {
  const both = validateSegment({ ...seg, ports: { lan1: 'untagged', lan2: 'untagged' } }, ctx);
  assert.ok(
    both.errors.some((e) => /no wired port on your management network/.test(e)),
    both.errors.join(' | ')
  );

  const one = validateSegment({ ...seg, ports: { lan1: 'untagged' } }, ctx);
  assert.equal(one.errors.length, 0, one.errors.join(' | '));
  assert.ok(one.warnings.some((w) => /lan1 will be moved/.test(w)));
});
