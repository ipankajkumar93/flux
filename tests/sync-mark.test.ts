// HW-133: an access point that missed a sync stays "Out of sync" until it is synced, also when its profile number
// already equals the Gateway's (the shared roaming keys are not part of that number).
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter } from './helpers/mockRouter';
import {
  clearBeaconOutOfSync,
  meshSyncState,
  reconcileOutOfSyncNodes,
  syncAdoptedBeacons,
  type GatewayWifiProfile
} from '../src/lib/meshSync';

const IP = '192.168.1.3';
const gw = { country: 'IN', ssids: [], profileRev: 'r1' } as unknown as GatewayWifiProfile;
const node = (profile_rev: string) => ({ ip: IP, name: 'AP', role: 'agent', mode: 'adopt', profile_rev });
const marked = () => get(meshSyncState).outOfSyncIps;

test('missed with the same number: marked until it is synced', async () => {
  const r = createMockRouter({}); // nobody is signed in to the access point
  try {
    const res = await syncAdoptedBeacons({ nodes: [node('r1')], profile: gw });
    assert.deepEqual(res.outOfSyncIps, [IP]);
    reconcileOutOfSyncNodes([node('r1')], 'r1');
    assert.deepEqual(marked(), [IP], 'the Beacons page still says so');
    clearBeaconOutOfSync(IP);
    reconcileOutOfSyncNodes([node('r1')], 'r1');
    assert.deepEqual(marked(), []);
  } finally {
    r.restore();
  }
});

test('missed with another number: the mark goes once the numbers agree (synced from another computer)', async () => {
  const r = createMockRouter({});
  try {
    await syncAdoptedBeacons({ nodes: [node('r0')], profile: gw });
    reconcileOutOfSyncNodes([node('r0')], 'r1');
    assert.deepEqual(marked(), [IP]);
    reconcileOutOfSyncNodes([node('r1')], 'r1');
    assert.deepEqual(marked(), []);
  } finally {
    r.restore();
  }
});
