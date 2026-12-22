import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mockCall } from '../src/lib/mockUbus';
import { resetAllBeaconSessions, signInBeacon } from '../src/lib/beaconSession';
import { syncSingleAdoptedBeacon } from '../src/lib/meshSync';
import { createMockRouter, ubusError, apCallBody } from './helpers/mockRouter';

// Regression (Phase 3, C-52 High, 2026-12-15): a failed `uci get wireless` on the Gateway was swallowed
// into an empty profile (ssids: [], country: ''). sync_wifi on each Adopted AP then deletes every LAN AP
// interface that doesn't match (flux.mesh _match_wifi_profile) and reloads Wi-Fi: one expired session or
// timeout wiped Wi-Fi on every beacon.
function routerWith(wirelessHandler: () => unknown) {
  const syncCalls: string[] = [];
  const router = createMockRouter({
    handlers: {
      'uci.get': (p: { config?: string }) =>
        p?.config === 'wireless' ? wirelessHandler() : mockCall('uci', 'get', p as Record<string, unknown>),
      'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'flux' }),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p: { body?: { params?: unknown[] } }) => {
        if (apCallBody(p).params[2] === 'sync_wifi') syncCalls.push('sync_wifi');
        return mockCall('flux.ap', 'call', p as Record<string, unknown>);
      }
    }
  });
  return { router, syncCalls };
}

test('a failed Gateway Wi-Fi read never reaches a beacon as an empty profile', async () => {
  const { router, syncCalls } = routerWith(() => ubusError(7));
  resetAllBeaconSessions();
  try {
    await signInBeacon('192.168.1.2', 'root', 'secret');
    const out = await syncSingleAdoptedBeacon('192.168.1.2');
    assert.equal(out.ok, false);
    assert.deepEqual(syncCalls, [], 'no sync_wifi sent');
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
});

test('a Gateway with no LAN Wi-Fi networks sends nothing instead of wiping beacons', async () => {
  const { router, syncCalls } = routerWith(() => ({
    values: {
      radio0: { '.type': 'wifi-device', band: '5g', country: 'IN' },
      guest0: {
        '.type': 'wifi-iface',
        device: 'radio0',
        mode: 'ap',
        network: 'guest',
        ssid: 'Guest',
        encryption: 'none'
      }
    }
  }));
  resetAllBeaconSessions();
  try {
    await signInBeacon('192.168.1.2', 'root', 'secret');
    const out = await syncSingleAdoptedBeacon('192.168.1.2');
    assert.equal(out.ok, false);
    assert.match(out.error ?? '', /no main Wi-Fi/i);
    assert.deepEqual(syncCalls, []);
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
});

test('beacon side refuses an empty sync_wifi payload (rpcd helper and mock agree)', () => {
  const sh = readFileSync(join(process.cwd(), 'openwrt/files-mesh/usr/libexec/rpcd/flux.mesh'), 'utf8');
  const start = sh.indexOf('sync_wifi)');
  const block = sh.slice(start, sh.indexOf('_match_wifi_profile "$pjson"', start));
  assert.ok(start > 0 && block.length > 0);
  assert.match(block, /has_ssids=/, 'counts the SSIDs in the payload');
  assert.match(block, /if \[ "\$has_ssids" = "1" \]; then/, 'only matches the profile when there are some');
  const mock = mockCall('flux.mesh', 'sync_wifi', { payload: { ssids: [] } }) as { ok?: boolean };
  assert.equal(mock.ok, false);
});

test('a router without Wi-Fi (no wireless config) reads as an empty profile, and sync still sends nothing', async () => {
  const { router, syncCalls } = routerWith(() => ubusError(4));
  resetAllBeaconSessions();
  try {
    const { readGatewayMainWifiProfile } = await import('../src/lib/meshSync');
    assert.deepEqual((await readGatewayMainWifiProfile()).ssids, []);
    await signInBeacon('192.168.1.2', 'root', 'secret');
    assert.equal((await syncSingleAdoptedBeacon('192.168.1.2')).ok, false);
    assert.deepEqual(syncCalls, []);
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
});
