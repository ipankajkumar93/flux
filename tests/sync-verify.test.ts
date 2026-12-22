import test from 'node:test';
import assert from 'node:assert/strict';
import { mockCall } from '../src/lib/mockUbus';
import { resetAllBeaconSessions, signInBeacon } from '../src/lib/beaconSession';
import { readGatewayMainWifiProfile, syncSingleAdoptedBeacon } from '../src/lib/meshSync';
import { createMockRouter } from './helpers/mockRouter';

const radio = { '.type': 'wifi-device', band: '5g', country: 'IN' };

// Regression (Phase 3, C-54 High, 2026-12-15): unset ieee80211r means OFF in OpenWrt, but encrypted
// SSIDs were pushed with roaming ON; and when every Gateway SSID was disabled, they were pushed anyway
// without a disabled flag, so beacons broadcast networks the Gateway had turned off.
test('Gateway profile: unset 802.11r is off, and disabled SSIDs are never pushed', async () => {
  const router = createMockRouter({
    uci: {
      wireless: {
        radio0: radio,
        a: {
          '.type': 'wifi-iface',
          device: 'radio0',
          mode: 'ap',
          network: 'lan',
          ssid: 'Home',
          encryption: 'psk2',
          key: 'Secret123!'
        },
        b: {
          '.type': 'wifi-iface',
          device: 'radio0',
          mode: 'ap',
          network: 'lan',
          ssid: 'Fast',
          encryption: 'sae',
          key: 'Secret123!',
          ieee80211r: '1'
        }
      }
    },
    handlers: { 'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'flux' }) }
  });
  try {
    const p = await readGatewayMainWifiProfile();
    const bySsid = Object.fromEntries(p.ssids.map((s) => [s.ssid, s]));
    assert.equal(bySsid.Home?.roaming, false, 'unset ieee80211r is off');
    assert.equal(bySsid.Fast?.roaming, true);

    router.uci.wireless = {
      radio0: radio,
      a: {
        '.type': 'wifi-iface',
        device: 'radio0',
        mode: 'ap',
        network: 'lan',
        ssid: 'Home',
        encryption: 'psk2',
        key: 'Secret123!',
        disabled: '1'
      }
    };
    assert.deepEqual((await readGatewayMainWifiProfile()).ssids, [], 'all disabled: nothing to push');
  } finally {
    router.restore();
  }
});

// Regression (Phase 3, C-53 High, 2026-12-15): any reply except `ok: false` (even `{}`) counted as
// success and cleared "out of sync" without checking the beacon actually applied the profile.
test('sync is only reported successful when the beacon confirms the new profile revision', async () => {
  let syncReply: Record<string, unknown> = {};
  let beaconRev = 'stale';
  const router = createMockRouter({
    uci: {
      wireless: {
        radio0: radio,
        a: {
          '.type': 'wifi-iface',
          device: 'radio0',
          mode: 'ap',
          network: 'lan',
          ssid: 'Home',
          encryption: 'psk2',
          key: 'Secret123!'
        }
      }
    },
    handlers: {
      'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'flux', profile_rev: 'rev-gw' }),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p: { body?: { id?: number; params?: unknown[] } }) => {
        const [, obj, method] = (p?.body?.params ?? []) as [unknown, string, string];
        const reply = (r: unknown) => ({
          ok: true,
          scheme: 'https',
          response: { jsonrpc: '2.0', id: p?.body?.id ?? 1, result: [0, r] }
        });
        if (obj === 'flux.mesh' && method === 'sync_wifi') return reply(syncReply);
        if (obj === 'flux.mesh' && method === 'status')
          return reply({ role: 'agent', mode: 'adopt', profile_rev: beaconRev });
        return mockCall('flux.ap', 'call', p as Record<string, unknown>);
      }
    }
  });
  resetAllBeaconSessions();
  try {
    await signInBeacon('192.168.1.2', 'root', 'secret');

    syncReply = {};
    assert.equal((await syncSingleAdoptedBeacon('192.168.1.2')).ok, false, 'empty reply is not success');

    syncReply = { ok: true, profile_rev: 'rev-gw' };
    beaconRev = 'stale';
    assert.equal((await syncSingleAdoptedBeacon('192.168.1.2')).ok, false, 'beacon did not store the new revision');

    beaconRev = 'rev-gw';
    assert.equal((await syncSingleAdoptedBeacon('192.168.1.2')).ok, true);
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
});
