import test from 'node:test';
import assert from 'node:assert/strict';
import { detectSwitchInventory } from '../src/lib/vlanAdapters';

// Regression (Phase 3, C-41 High, 2026-12-15): bridge-vlan rows were read for ALL bridges but writes go
// to the managed bridge. A VLAN row on another bridge made a flat br-lan look already migrated, so the
// first segment added a br-lan bridge-vlan without VLAN 1 and cut the LAN (rollback the only protection).
test('DSA inventory only uses VLAN rows of the managed bridge', () => {
  const inv = detectSwitchInventory(
    {},
    {
      br_lan: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'] },
      lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
      br_lab: { '.type': 'device', name: 'br-lab', type: 'bridge', ports: ['lan9'] },
      lab_v5: { '.type': 'bridge-vlan', device: 'br-lab', vlan: '5', ports: ['lan9:u*'] }
    }
  );
  assert.equal(inv.model, 'dsa');
  assert.equal(inv.bridgeDevice, 'br-lan');
  assert.equal(inv.needsVlanMigration, true, 'br-lan is still flat');
  assert.deepEqual(inv.vlanRows, [], 'rows of other bridges are not ours');
  assert.ok(!inv.lanPorts.includes('lan9'));
});
