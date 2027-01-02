// Mesh membership: live identity beats the stale umdns cache, join-id tombstones,
// default steering on adoption, and rollback-safe steering saves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mockCall } from '../src/lib/mockUbus';
import { makeApi } from '../src/lib/pluginApi';
import { createMockRouter } from './helpers/mockRouter';
import { readSource } from './helpers/source';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const mesh = read('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh');
const block = (name: string, next: string) => mesh.slice(mesh.indexOf(`\t\t\t${name})`), mesh.indexOf(`\t\t\t${next})`));

/** One rpcd ACL group: the ubus methods it may read and write. */
type AclGroup = { read?: { ubus?: Record<string, string[]> }; write?: { ubus?: Record<string, string[]> } } | null;

/** A `uci get` reply from the demo mock. */
type UciGetReply = { values: Record<string, Record<string, unknown>> };

test('identity is public, read-only and carries no secrets; only it is granted to the null session', () => {
  // Code only: the block's own comment says what it never returns.
  const id = block('identity', 'check_gateway').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.ok(id.length > 200);
  for (const forbidden of ['_join_code', '_new_join_key', 'pin', 'join_code', 'mesh-key', '_pair new', '_pair check', 'password', 'uci -q set', 'commit', '_sync_umdns', '_ensure_umdns']) {
    assert.ok(!id.includes(forbidden), `identity must not touch ${forbidden}`);
  }
  assert.match(id, /json_add_string join_id/);
  const acl = JSON.parse(read('openwrt/files-mesh/usr/share/rpcd/acl.d/flux-mesh-public.json'));
  assert.deepEqual(Object.keys(acl), ['unauthenticated']);
  assert.deepEqual(acl.unauthenticated.read.ubus, { 'flux.mesh': ['identity'] });
  assert.equal(acl.unauthenticated.write, undefined);
  assert.match(read('openwrt/Makefile'), /flux-mesh-public\.json \$\(1\)\/usr\/share\/rpcd\/acl\.d\/flux-mesh-public\.json/);
  assert.match(mesh, /"identity": \{ "ip": "", "join_id": "", "joined": 0, "nonce": "", "at": "", "kid": "", "colours": false, "steady": false \}/, 'listed in the rpcd method signature');
});

test('Gateway nodes: live identities override the umdns cache; tombstones use the join id', () => {
  const nodes = block('nodes', 'set_roaming');
  assert.match(nodes, /IDENT_JSON="\$\(_fetch_identities/);
  assert.match(nodes, /if \(live\.role == "standalone"\) \{ push\(unblock, ip\); continue; \}/);
  assert.match(nodes, /remJid && live\.join_id && live\.join_id != remJid/, 'join-id compare only when the tombstone has one');
  assert.match(nodes, /if \(liveGone\(live\)\) \{\s*delete peersCache\[ip\];/, 'router that left is forgotten even if umdns is stale');
  assert.match(nodes, /for \(let ip in dropIps\) delete peersCache\[ip\];/, 'no deletes while iterating');
  assert.match(nodes, /online: !!onlineSet\[ip\] \|\| !!live/);
  const rm = block('remove_node', 'apply');
  assert.match(rm, /rm_ident="\$\(_fetch_identities "\$target_ip"\)"/);
  assert.match(rm, /meta\[ip\] = \{ ts: .*jid: /);
  assert.match(rm, /\*\[!0-9\.\]\*\|[^)]*\) target_ip="" ;;[\s\S]*Invalid IPv4 address/, 'IP validated before use');
  // join id lifecycle
  assert.match(mesh, /uci -q set flux\.mesh\.join_id="\$\(_new_join_id\)"/);
  assert.match(mesh, /uci -q delete flux\.mesh\.join_id/);
  assert.match(mesh, /joined=%s;jid=%s/, 'join id announced in mDNS TXT too');
  // identity fetch is bounded and cleans up
  assert.match(mesh, /--connect-timeout 2 -m 3/);
  assert.match(mesh, /case "\$ip" in ""\|\*\[!0-9\.\]\*\) return 1 ;; esac/);
  assert.match(mesh, /rm -rf "\$tmpdir"/);
});

test('adoption turns on Band Steering + Roaming Assistant (-75 dBm); the Gateway only if never configured', () => {
  assert.match(mesh, /_apply_default_steering\(\) \{/);
  for (const kv of ["load_balancing_threshold='1'", "band_steering_threshold='5'", "min_snr='0'", "roam_trigger_snr='-70'", "local_mode='0'"]) {
    assert.ok(mesh.includes(`.${kv}`), kv);
  }
  const join = block('join', 'sync_wifi');
  assert.match(join, /_enforce_usteer_only\n\t+_apply_default_steering 1\n\t+_sync_ntp_and_tz/, 'before the profile sync that restarts steering');
  assert.match(block('set_mode', 'join'), /_apply_default_steering 1/);
  assert.match(block('set_role', 'set_mode'), /if _apply_default_steering 0; then/);
});

test('mock parity: steering defaults on adopt, off on leave; beacon re-adoption is visible again', () => {
  mockCall('flux.mesh', 'leave', {});
  const off = (mockCall('uci', 'get', { config: 'usteer' }) as UciGetReply).values['@usteer[0]'];
  assert.equal(off.min_snr, '0');
  assert.equal(off.load_balancing_threshold, '0');
  mockCall('flux.mesh', 'set_role', { role: 'agent' });
  mockCall('flux.mesh', 'set_mode', { mode: 'adopt' });
  const on = (mockCall('uci', 'get', { config: 'usteer' }) as UciGetReply).values['@usteer[0]'];
  assert.equal(on.min_snr, '0');
  assert.equal(on.roam_trigger_snr, '-70');
  assert.equal(on.load_balancing_threshold, '1');
  assert.equal(on.band_steering_threshold, '5');
  const id = mockCall('flux.mesh', 'identity', {}) as Record<string, unknown>;
  assert.equal(id.role, 'agent');
  assert.equal('pin' in id || 'join_code' in id, false);
  mockCall('flux.mesh', 'set_role', { role: 'controller' });

  // Beacon leaves on its own -> Gateway drops it; re-adopts -> visible again.
  const relay = (method: string, args: Record<string, unknown> = {}) =>
    mockCall('flux.ap', 'call', { ip: '192.168.1.2', body: { jsonrpc: '2.0', id: 1, method: 'call', params: ['x', 'flux.mesh', method, args] } }) as Record<string, unknown>;
  const listed = () => (mockCall('flux.mesh', 'nodes', {}) as { nodes: Array<{ ip?: string }> }).nodes.some((n) => n.ip === '192.168.1.2');
  assert.equal(listed(), true);
  relay('leave');
  assert.equal(listed(), false);
  relay('set_mode', { mode: 'adopt' });
  assert.equal(listed(), true);
});

test('steering saves use the verified rollback when the core offers it', async () => {
  const js = read('public/plugins/mesh/mesh.js');
  assert.match(js, /if \(typeof api\.ubus\.applyVerified === 'function'\) \{\s*await api\.ubus\.applyVerified\(\{ configs: \[state\.engine, 'wireless'\] \}\);/);
  assert.match(js, /\} else \{\s*await api\.ubus\.uciApply\(\);/, 'older cores still work');
  const router = createMockRouter({ uci: { usteer: { s: { '.type': 'usteer' } } } });
  try {
    const api = makeApi();
    assert.equal(typeof api.ubus.applyVerified, 'function');
    await api.ubus.uciSet('usteer', 's', { min_snr: '-75' });
    await api.ubus.applyVerified({ configs: ['usteer'] });
    const seq = router.calls.filter((c) => c.object === 'uci' && (c.method === 'apply' || c.method === 'confirm'));
    assert.deepEqual(seq.map((c) => c.method), ['apply', 'confirm']);
    assert.equal(seq[0].params.rollback, true);
  } finally {
    router.restore();
  }
});

test('AP can ask its Gateway whether it was removed (no stuck "Managed by Gateway" orphan)', () => {
  // Regression (hardware): `local args="${2:-\{\}}"` keeps the backslashes in ash, so every
  // argument-less identity probe sent invalid JSON and the Gateway never saw re-joined routers.
  const fn = mesh.slice(mesh.indexOf('_identity_one() {'), mesh.indexOf('_fetch_identities() {'));
  assert.doesNotMatch(fn, /\$\{2:-\\\{/);
  assert.match(fn, /\[ -n "\$args" \] \|\| args='\{\}'/);

  // Gateway answers membership only for validated ip / hex join id / integer time, without
  // json_load (which would wipe the identity object it already built).
  const id = block('identity', 'check_gateway').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.match(id, /jsonfilter -s "\$q_in" -e '@\.ip'/);
  assert.doesNotMatch(id, /json_load/);
  assert.match(id, /\*\[!0-9a-f\]\*\) q_jid=""/);
  assert.match(id, /json_add_string member/);

  const cg = block('check_gateway', 'new_join_code');
  for (const st of ['not_agent', 'unreachable', 'gateway_left', 'removed', 'member']) assert.ok(cg.includes(st), st);
  assert.doesNotMatch(cg, /uci -q (set|delete|commit)|leave|_set_state/, 'check_gateway is read-only');

  // ACL: authenticated read only; never public.
  const acl = JSON.parse(read('openwrt/files/usr/share/rpcd/acl.d/flux.json'));
  const groups = Object.values(acl as Record<string, AclGroup>);
  assert.ok(groups.some((g) => g?.read?.ubus?.['flux.mesh']?.includes('check_gateway')));
  assert.ok(!groups.some((g) => g?.write?.ubus?.['flux.mesh']?.includes('check_gateway')));
  const pub = JSON.parse(read('openwrt/files-mesh/usr/share/rpcd/acl.d/flux-mesh-public.json'));
  assert.deepEqual(pub.unauthenticated.read.ubus['flux.mesh'], ['identity']);

  // Joining a Gateway drops a stale tombstone for it; promotion restores 802.11r unless turned off.
  const join = block('join', 'sync_wifi');
  assert.match(join, /del_list flux\.mesh\.removed_nodes="\$main_ip"/);
  const role = block('set_role', 'set_mode');
  assert.match(role, /roaming_pref[^\n]*!= "off"/);
  assert.match(role, /_apply_roaming 1/);
  assert.match(block('set_roaming', 'set_role'), /roaming_pref=/);

  // Mock parity + UI wiring.
  assert.deepEqual((mockCall('flux.mesh', 'check_gateway', {}) as { state?: unknown }).state !== undefined, true);
  const banner = read('src/components/MeshMembershipBanner.svelte');
  assert.match(banner, /'check_gateway'/);
  assert.match(banner, /\$session\.readOnly/);
  assert.match(read('src/screens/Wireless.svelte'), /<MeshMembershipBanner/);
  assert.match(readSource('src/screens/Beacons.svelte'), /<MeshMembershipBanner/);
});

test('802.11v is written only where hostapd supports it (detected from its ubus methods)', () => {
  const fn = mesh.slice(mesh.indexOf('_wpad_has_wnm() {'), mesh.indexOf('\n}\n', mesh.indexOf('_wpad_has_wnm() {')));
  assert.match(fn, /ubus -v list "\$obj"[^\n]*bss_transition_request/, 'live capability check first');
  const plugin = read('public/plugins/mesh/mesh.js');
  assert.match(plugin, /wnm: Boolean\(info\?\.wnm\)/);
  assert.match(plugin, /if \(state\.wnm\) \{[\s\S]*?patch\.ieee80211v = '1'/);
  assert.match(plugin, /no 802\.11v on this wpad/, 'card does not claim 802.11v when unsupported');
});

test('U-TD0: flux.mesh _roaming_stats separates configured vs active and checks parent radio disabled', () => {
  const fn = mesh.slice(mesh.indexOf('_roaming_stats() {'), mesh.indexOf('\n}\n', mesh.indexOf('_roaming_stats() {')));
  assert.match(fn, /wireless\.\$dev\.disabled/);
  assert.match(fn, /case "\$enc" in none\|owe\) continue/);
  const status = block('status', 'identity');
  assert.match(status, /json_add_boolean roaming "\$\{r_conf:-0\}"/);
  assert.match(status, /json_add_boolean roaming_active "\$\{r_active:-0\}"/);
  assert.match(status, /json_add_int lan_ap_total/);
  assert.match(status, /json_add_int lan_ap_enabled/);
  const st = mockCall('flux.mesh', 'status', {}) as Record<string, unknown>;
  assert.equal(typeof st.roaming_active, 'boolean');
  assert.equal(typeof st.lan_ap_total, 'number');
  assert.equal(typeof st.lan_ap_enabled, 'number');
});
