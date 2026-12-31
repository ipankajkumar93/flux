// HIL HW-5: the Gateway's roaming/steering (usteer) travels with the Wi-Fi profile to Adopted APs,
// changes the profile revision (so APs show Out of sync), and an Adopted AP's Mesh page is read-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeProfileRev, macFilterOf, steeringFromUsteer, type JoinV3Ssid } from '../src/lib/meshCrypto';
import { readGatewayMainWifiProfile } from '../src/lib/meshSync';
import { createMockRouter } from './helpers/mockRouter';

const MESH = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
const PLUGIN = readFileSync('public/plugins/mesh/mesh.js', 'utf8');

test('steeringFromUsteer normalises like the Mesh page (band on/off, roaming assistant level)', () => {
  assert.deepEqual(steeringFromUsteer({ load_balancing_threshold: '1', band_steering_threshold: '5', min_snr: '-75' }), { band_steering: true, roam_assist: '-75' });
  assert.deepEqual(steeringFromUsteer({ load_balancing_threshold: '0', band_steering_threshold: '5', min_snr: '-70' }), { band_steering: false, roam_assist: '-70' });
  assert.deepEqual(steeringFromUsteer({ min_snr: '-82' }), { band_steering: false, roam_assist: '-80' });
  assert.deepEqual(steeringFromUsteer({ min_snr: '0' }), { band_steering: false, roam_assist: 'off' });
  // The level is 5 below the limit for asking; an older section with min_snr reads the same, so the profile revision stays.
  assert.deepEqual(steeringFromUsteer({ min_snr: '0', roam_trigger_snr: '-70' }), { band_steering: false, roam_assist: '-75' });
  assert.deepEqual(steeringFromUsteer({ min_snr: '-75', roam_trigger_snr: '-70' }), { band_steering: false, roam_assist: '-75' });
  assert.deepEqual(steeringFromUsteer({ roam_trigger_snr: '-70' }), { band_steering: false, roam_assist: '-75' });
  assert.deepEqual(steeringFromUsteer({ roam_trigger_snr: '-74' }), { band_steering: false, roam_assist: '-80' });
  assert.deepEqual(steeringFromUsteer({ min_snr: 'junk' }), { band_steering: false, roam_assist: 'off' });
});

test('profile revision: unchanged without steering, and a steering change gives a new revision', () => {
  const ssids: JoinV3Ssid[] = [{ ssid: 'Home', enc: 'sae-mixed', key: 'k', band: '2g', hidden: false, isolate: false, roaming: true }];
  const base = computeProfileRev('IN', ssids);
  assert.equal(computeProfileRev('IN', ssids, undefined), base, 'no usteer: same revision as before HW-5');
  const a = computeProfileRev('IN', ssids, { band_steering: true, roam_assist: '-75' });
  const b = computeProfileRev('IN', ssids, { band_steering: true, roam_assist: '-70' });
  assert.notEqual(a, base);
  assert.notEqual(a, b, 'threshold -75 -> -70 marks APs Out of sync');
  // Backend parity: the ucode side hashes { country, ssids, steering } in the same order and shape.
  assert.match(MESH, /let revSrc = \{ country: country, ssids: norm \};\s*if \(steering\) revSrc\.steering = steering;/);
  assert.match(MESH, /steering = \{\s*band_steering: [^,]+,\s*roam_assist: /);
});

test('readGatewayMainWifiProfile carries the Gateway steering (and none without usteer)', async () => {
  const wireless = {
    radio0: { '.type': 'wifi-device', band: '2g', country: 'IN' },
    default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'sae-mixed', key: 'StrongPass12!' }
  };
  const handlers = { 'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'flux' }), 'network.wireless.status': () => ({}) };
  let r = createMockRouter({ uci: { wireless, usteer: { cfg1: { '.type': 'usteer', load_balancing_threshold: '1', band_steering_threshold: '5', min_snr: '-70' } } }, handlers });
  try {
    const p = await readGatewayMainWifiProfile();
    assert.deepEqual(p.steering, { band_steering: true, roam_assist: '-70' });
    assert.equal(p.profileRev, computeProfileRev('IN', p.ssids, p.steering));
  } finally { r.restore(); }
  r = createMockRouter({ uci: { wireless }, handlers });
  try {
    assert.equal((await readGatewayMainWifiProfile()).steering, undefined);
  } finally { r.restore(); }
  const ms = readFileSync('src/lib/meshSync.ts', 'utf8');
  assert.match(ms, /ssids: gw\.ssids,\s*nets: gw\.nets,\s*\.\.\.\(gw\.steering \? \{ steering: gw\.steering \} : \{\}\)/, 'sync_wifi payload carries it');
});

/** Runs flux.mesh `_apply_payload_steering` on a stub usteer section; jq stands in for ucode's parse. */
function applySteering(payload: unknown, start: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'flux-steer-'));
  const state = join(dir, 'state');
  writeFileSync(state, Object.entries(start).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  const fn = /^_apply_payload_steering\(\) \{[\s\S]*?^\}/m.exec(MESH)?.[0];
  assert.ok(fn);
  const script = `
STATE=${state}
uci() {
  [ "$1" = "-q" ] && shift
  case "$1" in
    show) echo "usteer.s1=usteer" ;;
    set) kv=\${2#usteer.s1.}; k=\${kv%%=*}; v=\${kv#*=}; v=\${v#\\'}; v=\${v%\\'}; grep -v "^$k=" "$STATE" > "$STATE.n"; echo "$k=$v" >> "$STATE.n"; mv "$STATE.n" "$STATE" ;;
    commit) echo "commit=1" >> "$STATE" ;;
  esac
}
ucode() { jq -r 'if (.steering|type)=="object" then ((if .steering.band_steering==true then "1" else "0" end)+" "+(.steering.roam_assist|tostring)) else empty end'; }
_usteer_section() { echo s1; }
_apply_default_steering() { :; }
test() { [ "$1" = "-x" ] && return 0; command test "$@"; }
${fn.replace('[ -x /etc/init.d/usteer ] || return 0', 'true')}
_apply_payload_steering '${JSON.stringify(payload)}'
`;
  execFileSync('sh', ['-c', script]);
  return Object.fromEntries(readFileSync(state, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split('=')));
}

test('AP side: _apply_payload_steering writes the Mesh page values, ignores absent/invalid steering', () => {
  const on = applySteering({ steering: { band_steering: true, roam_assist: '-70' } }, { min_snr: '-75' });
  assert.equal(on.min_snr, '0', 'HW-163: a weak device is never thrown out');
  assert.equal(on.roam_trigger_snr, '-65');
  assert.equal(on.roam_scan_snr, '-60');
  assert.equal(on.min_snr_kick_delay, '0');
  assert.equal(on.load_balancing_threshold, '1');
  assert.equal(on.band_steering_threshold, '5');
  assert.equal(on.commit, '1');
  const off = applySteering({ steering: { band_steering: false, roam_assist: 'off' } }, {});
  assert.deepEqual([off.min_snr, off.load_balancing_threshold, off.assoc_steering], ['0', '0', '0']);
  assert.deepEqual(applySteering({ ssids: [] }, { min_snr: '-75' }), { min_snr: '-75' }, 'no steering: untouched');
  assert.deepEqual(applySteering({ steering: { band_steering: true, roam_assist: '-60; reboot' } }, { min_snr: '-75' }), { min_snr: '-75' }, 'invalid level: untouched');
  // Wired into every path that applies a Gateway profile (join, set_mode adopt, sync_wifi).
  assert.match(MESH, /_apply_payload_steering "\$payload_json"\s*_reload_steering\s*\}/);
  assert.match(MESH, /if \(type\(w\.steering\) == "object"\) payload\.steering = w\.steering;/, 'join code carries it');
});

test('Mesh page: Gateway changes sync to Adopted APs; on an Adopted AP the controls are read-only', () => {
  assert.match(PLUGIN, /const isManagedAp = \(status\) => Boolean\(status\) && status\.role === 'agent' && status\.mode !== 'monitor';/);
  assert.match(PLUGIN, /if \(!status \|\| status\.role !== 'controller'\) return;\s*if \(api\.mesh && typeof api\.mesh\.syncAdopted === 'function'\)/);
  assert.equal((PLUGIN.match(/await syncAdoptedAps\(api, status\);/g) ?? []).length, 2, 'after roaming and after steering saves');
  assert.match(PLUGIN, /class="mx-bandsteer"[^>]*steer\.engine === 'none' \|\| managed \? 'disabled'/);
  assert.match(PLUGIN, /class="mx-roam"[^>]*\$\{lockAttr\}/);
  assert.match(PLUGIN, /Set on the Gateway/);
  const api = readFileSync('src/lib/pluginApi.ts', 'utf8');
  assert.match(api, /mesh: \{\s*syncAdopted: \(\) => autoSyncGatewayMesh\(\)/);
});

test('HW-107: the block list of the Gateway goes to the access points and marks them Out of sync', async () => {
  assert.deepEqual(macFilterOf({ macfilter: 'deny', maclist: ['02:00:00:00:00:0b', '02:00:00:00:00:0A', '02:00:00:00:00:0a', "x'; reboot"] }), {
    macfilter: 'deny',
    maclist: ['02:00:00:00:00:0A', '02:00:00:00:00:0B']
  });
  assert.deepEqual(macFilterOf({ macfilter: 'allow', maclist: '02:00:00:00:00:0a 02:00:00:00:00:0b' }).maclist?.length, 2);
  for (const none of [{}, { macfilter: 'disable', maclist: ['02:00:00:00:00:0a'] }, { macfilter: 'deny' }, { macfilter: 'deny', maclist: ['junk'] }])
    assert.deepEqual(macFilterOf(none), {}, JSON.stringify(none));

  const ap = { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'psk2', key: 'k'.repeat(12) };
  const read = async (more: Record<string, unknown>) => {
    const router = createMockRouter({
      uci: { wireless: { radio0: { '.type': 'wifi-device', band: '2g' }, home: { ...ap, ...more } }, usteer: {} },
      handlers: { 'flux.mesh.status': () => ({ role: 'controller' }), 'network.wireless.status': () => ({}) }
    });
    try {
      return await readGatewayMainWifiProfile();
    } finally {
      router.restore();
    }
  };
  const [plain, blocked] = [await read({}), await read({ macfilter: 'deny', maclist: ['02:00:00:00:00:0a'] })];
  assert.equal('macfilter' in plain.ssids[0]!, false, 'nothing new without a filter: older versions stay in sync');
  assert.deepEqual([blocked.ssids[0]!.macfilter, blocked.ssids[0]!.maclist], ['deny', ['02:00:00:00:00:0A']]);
  assert.notEqual(plain.profileRev, blocked.profileRev);
  // The router side: the same text in the revision, and the list is written or taken away with the profile.
  assert.match(MESH, /n\.macs = s\.macfilter \+ ":" \+ join\(",", s\.maclist\)/);
  assert.match(MESH, /c\.set\("wireless", targetSec, "maclist", macs\);\s*\} else \{\s*c\.delete\("wireless", targetSec, "macfilter"\);/);
});
