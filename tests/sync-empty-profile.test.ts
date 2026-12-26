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
  const sent: Record<string, unknown>[] = [];
  const router = createMockRouter({
    handlers: {
      'uci.get': (p: { config?: string }) =>
        p?.config === 'wireless' ? wirelessHandler() : mockCall('uci', 'get', p as Record<string, unknown>),
      'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'flux' }),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p: { body?: { params?: unknown[] } }) => {
        const prm = apCallBody(p).params;
        if (prm[2] === 'sync_wifi') {
          syncCalls.push('sync_wifi');
          sent.push(((prm[3] ?? {}) as { payload?: Record<string, unknown> }).payload ?? {});
        }
        return mockCall('flux.ap', 'call', p as Record<string, unknown>);
      }
    }
  });
  return { router, syncCalls, sent };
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

// U-MESH-EMPTY (user bug 2026-12-24): deleting the Gateway's LAST main network never reached Adopted APs
// (deleting one of two did). User decision: mirror it. A Gateway that was read, has radios and broadcasts no
// main network sends an explicit `no_networks` profile; a failed read (above) or no radios (below) still sends nothing.
test('a Gateway with radios but no main networks sends an explicit no_networks profile (guest untouched)', async () => {
  const { router, syncCalls, sent } = routerWith(() => ({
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
    const { readGatewayMainWifiProfile } = await import('../src/lib/meshSync');
    const gw = await readGatewayMainWifiProfile();
    assert.deepEqual(gw.ssids, []);
    assert.equal(gw.noNetworks, true);
    await signInBeacon('192.168.1.2', 'root', 'secret');
    await syncSingleAdoptedBeacon('192.168.1.2');
    assert.deepEqual(syncCalls, ['sync_wifi'], 'sent');
    assert.equal(sent[0]?.no_networks, true);
    assert.deepEqual(sent[0]?.ssids, []);
    assert.ok(typeof sent[0]?.profile_rev === 'string' && sent[0].profile_rev, 'carries a revision');
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
});

test('beacon side applies an empty profile only when explicit (rpcd _profile_kind and mock agree)', () => {
  const sh = readFileSync(join(process.cwd(), 'openwrt/files-mesh/usr/libexec/rpcd/flux.mesh'), 'utf8');
  const kind = sh.slice(sh.indexOf('_profile_kind() {'), sh.indexOf('_match_wifi_profile() {'));
  assert.match(kind, /length\(p\.ssids\) > 0\) print\("1"\)/);
  assert.match(kind, /p\.no_networks === true && type\(p\.profile_rev\) == "string" && length\(p\.profile_rev\) > 0\) print\("E"\)/);
  assert.match(kind, /else print\("0"\)/, 'anything else is refused');
  for (const name of ['sync_wifi)', 'elif [ "$next_mode" = "adopt" ]; then']) {
    const start = sh.indexOf(name);
    const block = sh.slice(start, sh.indexOf('_match_wifi_profile "$pjson"', start));
    assert.ok(start > 0 && block.length > 0, name);
    assert.match(block, /has_ssids="\$\(_profile_kind "\$pjson"\)"/, name);
    assert.match(block, /if \[ "\$has_ssids" = "1" \] \|\| \[ "\$has_ssids" = "E" \]; then/, name);
  }
  const call = (payload: unknown) => (mockCall('flux.mesh', 'sync_wifi', { payload }) as { ok?: boolean }).ok;
  assert.equal(call({ ssids: [] }), false, 'bare empty list: refused');
  assert.equal(call({ ssids: [], no_networks: true }), false, 'no revision: refused');
  assert.equal(call({ no_networks: true, profile_rev: 'abc' }), false, 'no list: refused');
  assert.equal(call({ ssids: [], no_networks: 'true', profile_rev: 'abc' }), false, 'flag must be boolean');
  assert.equal(call({ ssids: [], no_networks: true, profile_rev: 'abc' }), true, 'explicit: applied');
});

test('a router without Wi-Fi (no wireless config) reads as an empty profile, and sync still sends nothing', async () => {
  const { router, syncCalls } = routerWith(() => ubusError(4));
  resetAllBeaconSessions();
  try {
    const { readGatewayMainWifiProfile } = await import('../src/lib/meshSync');
    const gw = await readGatewayMainWifiProfile();
    assert.deepEqual(gw.ssids, []);
    assert.equal(gw.noNetworks, undefined, 'no radios: never an explicit empty profile');
    await signInBeacon('192.168.1.2', 'root', 'secret');
    const out = await syncSingleAdoptedBeacon('192.168.1.2');
    assert.equal(out.ok, false);
    assert.match(out.error ?? '', /no Wi-Fi radios/i);
    assert.deepEqual(syncCalls, []);
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
});

test('deletesLastMainNetwork: warns only when the last broadcast main network goes', async () => {
  const { deletesLastMainNetwork } = await import('../src/lib/wirelessView');
  const ss = (id: string, ssid: string, extra: Record<string, unknown> = {}) =>
    ({ ifaceId: id, ssid, mode: 'ap', network: 'lan', disabled: false, ...extra }) as never;
  const radios = [
    { id: 'radio0', disabled: false, ssids: [ss('a', 'Home-24'), ss('g', 'Guest', { network: 'guest' })] },
    { id: 'radio1', disabled: false, ssids: [ss('b', 'Home-5'), ss('off', 'Old', { disabled: true })] }
  ] as never;
  assert.equal(deletesLastMainNetwork(radios, (x) => x.ifaceId === 'a'), false, 'Home-5 remains');
  const one = [{ id: 'radio1', disabled: false, ssids: [ss('b', 'Home-5'), ss('g', 'Guest', { network: 'guest' })] }] as never;
  assert.equal(deletesLastMainNetwork(one, (x) => x.ifaceId === 'b'), true, 'guest does not count');
  assert.equal(deletesLastMainNetwork(one, (x) => x.ifaceId === 'g'), false, 'deleting guest');
  const offRadio = [{ id: 'radio1', disabled: true, ssids: [ss('b', 'Home-5')] }] as never;
  assert.equal(deletesLastMainNetwork(offRadio, () => true), false, 'nothing broadcast now: no change for APs');
  const shared = [
    { id: 'radio0', disabled: false, ssids: [ss('a', 'Home')] },
    { id: 'radio1', disabled: false, ssids: [ss('b', 'Home')] }
  ] as never;
  assert.equal(deletesLastMainNetwork(shared, (x) => x.ssid === 'Home'), true, 'All-bands delete of the only network');
});

test('the delete dialogs show the Adopted-AP warning only on a Gateway', () => {
  const w = readFileSync(join(process.cwd(), 'src/screens/Wireless.svelte'), 'utf8');
  const l = readFileSync(join(process.cwd(), 'src/components/wireless/WifiSharedList.svelte'), 'utf8');
  assert.match(w, /meshGateway = meshSt\?\.role === 'controller';/);
  const d = readFileSync(join(process.cwd(), 'src/components/wireless/WifiDeleteModal.svelte'), 'utf8');
  for (const src of [d, l]) assert.match(src, /meshGateway && deletesLastMainNetwork\(radios, [\s\S]{0,60}\)\s*\? ' ' \+\s*tr\(\s*'wireless\.lastMainNetworkAdopted'/);
  assert.match(readFileSync(join(process.cwd(), 'src/components/apDetail/ApModeSwitch.svelte'), 'utf8'), /\.\.\.\(gw\.noNetworks \? \{ no_networks: true \} : \{\}\)/, 'adopt mirrors too');
});
