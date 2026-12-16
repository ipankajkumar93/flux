// Port map rules split out in U-R5u, incl. the last-management-port lockout guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { segVlanSection, type Segment } from '../src/lib/segmentsModel';
import type { SwitchInventory } from '../src/lib/vlanAdapters';
import {
  directDisabled,
  directTitle,
  isLastMgmtPort,
  matrixRowLabel,
  portLabel,
  untaggedOwner
} from '../src/lib/segmentPortMapView';

const segs = [{ slug: 'iot', name: 'IoT', vlanId: 20 }] as Segment[];
const inv = {
  vlanRows: [
    { sectionId: 'lan_vlan1', vlan: 1, ports: { lan1: 'untagged', lan2: 'tagged' } },
    { sectionId: segVlanSection('iot'), vlan: 20, ports: { lan3: 'untagged' } },
    { sectionId: 'other', vlan: 30, ports: { lan4: 'untagged' } }
  ]
} as unknown as Pick<SwitchInventory, 'vlanRows'>;

test('portLabel follows the switch model', () => {
  assert.equal(portLabel('swconfig', '2'), 'Port 2');
  assert.equal(portLabel('dsa', 'lan1'), 'LAN1');
});

test('untaggedOwner names the main network, a segment or a bare VLAN, and skips the segment being edited', () => {
  assert.deepEqual(untaggedOwner(inv, segs, 'lan1', '', 1), { vlan: 1, isMgmt: true, label: 'Main network (VLAN 1)' });
  assert.equal(untaggedOwner(inv, segs, 'lan3', '', 1)!.label, 'IoT (VLAN 20)');
  assert.equal(untaggedOwner(inv, segs, 'lan3', 'iot', 1), null);
  assert.equal(untaggedOwner(inv, segs, 'lan4', '', 1)!.label, 'VLAN 30');
  assert.equal(untaggedOwner(inv, segs, 'lan2', '', 1), null, 'tagged is not an owner');
});

test('the only management port cannot be taken as Direct by another network', () => {
  assert.equal(isLastMgmtPort('lan1', ['lan1'], {}), true);
  assert.equal(isLastMgmtPort('lan1', ['lan1', 'lan2'], {}), false);
  assert.equal(isLastMgmtPort('lan9', ['lan1'], {}), false);
  assert.equal(directDisabled(null, true), true);
  assert.equal(directTitle(null, true), 'Last direct port on your management network');
  const other = { vlan: 30, isMgmt: false, label: 'VLAN 30' };
  assert.equal(directDisabled(other, false), true);
  assert.equal(directTitle(other, false), 'Already used by VLAN 30');
  const mgmt = { vlan: 1, isMgmt: true, label: 'Main network (VLAN 1)' };
  assert.equal(directDisabled(mgmt, false), false);
  assert.equal(directTitle(null, false), 'Untagged direct port');
});

test('matrix row label', () => {
  assert.equal(matrixRowLabel(segs, { vlan: 20, sectionId: 'x' }, 1), 'IoT');
  assert.equal(matrixRowLabel(segs, { vlan: 1, sectionId: 'x' }, 1), 'Main LAN');
  assert.equal(matrixRowLabel(segs, { vlan: 99, sectionId: 'vlan99' }, 1), 'vlan99');
});
