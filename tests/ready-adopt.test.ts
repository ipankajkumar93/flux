// U-TD13 "Ready to adopt": public ACL stays minimal, the Gateway-side helper keeps secrets off argv and
// refuses anything outside the LAN, and the UI maps every outcome. Behaviour against two real 25.12
// routers: scripts/test/adopt-checks.sh (container pair, run by hand).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mockCall } from '../src/lib/mockUbus';
import { adoptErrorText, parseAdoptReply, parseReadyNodes } from '../src/lib/readyAdopt';

const mesh = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
const method = (name: string) => {
  const start = mesh.indexOf(`\n\t\t\t${name})\n`);
  assert.ok(start > 0, `${name} method exists`);
  return mesh.slice(start, mesh.indexOf('\n\t\t\t\t;;\n', start));
};
const fn = (name: string) => {
  const start = mesh.indexOf(`\n${name}() {`);
  assert.ok(start >= 0, `${name}() exists`);
  return mesh.slice(start, mesh.indexOf('\n}\n', start));
};

/** One rpcd ACL group: the ubus methods it may read and write. */
type AclGroup = { read?: { ubus?: Record<string, string[]> }; write?: { ubus?: Record<string, string[]> } } | null;

test('public ACL grants identity only (no unauthenticated proof/cert oracle)', () => {
  const pub = JSON.parse(readFileSync('openwrt/files-mesh/usr/share/rpcd/acl.d/flux-mesh-public.json', 'utf8'));
  assert.deepEqual(pub.unauthenticated.read.ubus['flux.mesh'], ['identity']);
  assert.equal(pub.unauthenticated.write, undefined);
  assert.doesNotMatch(mesh, /\n\t\t\tprove\)\n|\n\t\t\tcert\)\n/);
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8'));
  const groups = Object.values(acl as Record<string, AclGroup>);
  assert.ok(groups.some((g) => g?.read?.ubus?.['flux.mesh']?.includes('ready_nodes')));
  assert.ok(groups.some((g) => g?.write?.ubus?.['flux.mesh']?.includes('adopt')));
  assert.ok(!groups.some((g) => g?.read?.ubus?.['flux.mesh']?.includes('adopt')), 'adopt is a write method');
});

test('flux-mesh depends on ucode-mod-digest (join codes use the digest module; absent on stock 25.12.6 images)', () => {
  assert.match(mesh, /import \{ sha256 \} from "digest"/);
  assert.match(readFileSync('openwrt/Makefile', 'utf8'), /DEPENDS:=\+flux \+usteer \+umdns \+ucode \+ucode-mod-fs \+ucode-mod-digest/);
});

test('every LAN request goes through the LAN-subnet guard and sends its body on stdin, never argv', () => {
  const rpc = fn('_lan_rpc');
  assert.match(rpc, /_lan_host_ok "\$2" \|\| \{ echo "-1"; return 0; \}/);
  assert.match(rpc, /--post-file=\/dev\/stdin/);
  assert.doesNotMatch(rpc, /--post-data/);
  const guard = mesh.slice(mesh.indexOf("_UC_LAN_HOST='"), mesh.indexOf("'\n", mesh.indexOf("_UC_LAN_HOST='") + 15));
  assert.match(guard, /o > 255\) return null/, 'octets are range-checked');
  assert.match(guard, /h != lanSelf && h != lanNet && h != lanBc/, 'self, network and broadcast are refused');
  const adopt = method('adopt');
  assert.doesNotMatch(adopt, /uclient-fetch|curl/, 'adopt only talks to the router through _lan_rpc');
  assert.doesNotMatch(adopt, /writefile|\/etc\/flux|\/tmp\//, 'nothing from the sign-in is written to disk');
  assert.match(adopt, /FLUX_U_PW="\$a_pw" ucode/, 'password reaches ucode through its environment');
  assert.match(adopt, /unset a_pw/);
});

test('adopt: gateway only, scheme picked before any secret, HTTP only with consent, AP-side step never remote', () => {
  const adopt = method('adopt');
  const order = ['not_gateway', 'invalid_lan_ip', 'https_unavailable', 'not_standalone', 'session login', 'preview_join', 'not_prepared', 'flux.mesh join', 'session destroy', '_rotate_pin'];
  let at = -1;
  for (const step of order) {
    const i = adopt.indexOf(step, at + 1);
    assert.ok(i > at, `${step} comes after the previous step`);
    at = i;
  }
  assert.match(adopt, /\[ "\$a_scheme" = "http" \] && ! _truthy "\$a_http"; then\n\t*a_err="https_unavailable"/);
  assert.match(adopt, /\[ "\$a_mode" = "adopt" \] && ! _truthy "\$\(_jget "\$a_pv" already_ap_mode\)"/);
  assert.match(adopt, /\[ "\$\(_jget "\$a_id" role\)" = "agent" \]/, 'success is read back from the router');
  const scan = method('ready_nodes');
  assert.match(scan, /"\$r_n" -ge 16/, 'probes run 16 at a time');
  assert.match(fn('_ready_candidates'), /length\(order\) < 48/);
  assert.match(fn('_ready_candidates'), /c\[5\] == dev/, 'ARP entries only from the LAN device');
});

test('parseReadyNodes keeps well-formed entries only', () => {
  assert.deepEqual(parseReadyNodes(null), []);
  assert.deepEqual(parseReadyNodes({ nodes: 'x' }), []);
  assert.deepEqual(
    parseReadyNodes({ nodes: [{ ip: '192.168.1.40', mac: 'AA', name: 'n', version: '1' }, { ip: 'evil.example' }, null, { ip: 5 }] }),
    [{ ip: '192.168.1.40', mac: 'AA', name: 'n', version: '1' }]
  );
  assert.deepEqual(parseReadyNodes({ nodes: [{ ip: '10.0.0.2', name: 7 }] }), [{ ip: '10.0.0.2', mac: '', name: '', version: '' }]);
});

test('parseAdoptReply + adoptErrorText cover every backend error code', () => {
  assert.deepEqual(parseAdoptReply({ ok: true, mode: 'monitor' }), { ok: true, mode: 'monitor' });
  assert.deepEqual(parseAdoptReply({ ok: true }), { ok: true, mode: 'adopt' });
  assert.deepEqual(parseAdoptReply(null), { ok: false, error: 'unknown', suggestedIp: '' });
  assert.deepEqual(parseAdoptReply({ ok: 1, error: 'rm -rf' }), { ok: false, error: 'unknown', suggestedIp: '' });
  assert.deepEqual(parseAdoptReply({ ok: false, error: 'ip_conflict', suggested_ip: '192.168.1.9' }), {
    ok: false,
    error: 'ip_conflict',
    suggestedIp: '192.168.1.9'
  });
  assert.equal(parseAdoptReply({ ok: false, error: 'ip_conflict', suggested_ip: '<b>' }).ok, false);
  const codes = [...mesh.matchAll(/a_err="([a-z_]+)"/g)].map((m) => m[1]!);
  assert.ok(codes.length >= 8);
  const generic = adoptErrorText('unknown');
  for (const c of new Set(codes)) {
    const r = parseAdoptReply({ ok: false, error: c });
    assert.ok(!r.ok && r.error === c, `${c} is a known code`);
    assert.notEqual(adoptErrorText(r.error), generic, `${c} has its own message`);
  }
  assert.match(adoptErrorText('ip_conflict', '192.168.1.9'), /192\.168\.1\.9/);
});

test('mock parity: scan, HTTP consent, wrong password, unprepared router, success removes it from the list', () => {
  mockCall('flux.mesh', 'set_role', { role: 'controller' });
  const list = mockCall('flux.mesh', 'ready_nodes', {}) as { ok: boolean; nodes: { ip: string }[] };
  assert.equal(list.ok, true);
  assert.deepEqual(parseReadyNodes(list).map((n) => n.ip), ['192.168.1.40', '192.168.1.41']);
  assert.equal((mockCall('flux.mesh', 'adopt', { ip: '192.168.1.40', password: 'wrong' }) as { error?: string }).error, 'auth_failed');
  assert.equal((mockCall('flux.mesh', 'adopt', { ip: '192.168.1.41', password: '', mode: 'monitor' }) as { error?: string }).error, 'https_unavailable');
  assert.equal((mockCall('flux.mesh', 'adopt', { ip: '192.168.1.41', password: '', mode: 'adopt', allow_http: true }) as { error?: string }).error, 'not_prepared');
  assert.equal((mockCall('flux.mesh', 'adopt', { ip: '8.8.8.8', password: '' }) as { error?: string }).error, 'invalid_lan_ip');
  assert.deepEqual(mockCall('flux.mesh', 'adopt', { ip: '192.168.1.40', password: 'pw', mode: 'adopt' }), { ok: true, mode: 'adopt', scheme: 'https' });
  const after = mockCall('flux.mesh', 'ready_nodes', {}) as { nodes: { ip: string }[] };
  assert.ok(!after.nodes.some((n) => n.ip === '192.168.1.40'));
  mockCall('flux.mesh', 'set_role', { role: 'standalone' });
  assert.equal((mockCall('flux.mesh', 'ready_nodes', {}) as { error?: string }).error, 'not_gateway');
});

test('Ready to adopt card: error state with retry, HTTP consent modal, 10-minute rescan cleared on destroy, read-only hidden', () => {
  const card = readFileSync('src/components/beacons/ReadyToAdoptCard.svelte', 'utf8');
  assert.match(card, /\{#if !\$session\.readOnly\}/);
  assert.match(card, /scanError/);
  assert.match(card, /tr\('common\.retry'/);
  assert.match(card, /setInterval\([\s\S]*POLL_MS\.readyAdoptScan\)/);
  assert.match(card, /onDestroy\(\(\) => \{\s*clearInterval\(rescan\)/);
  assert.match(card, /<Modal[\s\S]*open=\{httpAsk\}[\s\S]*onConfirm=\{\(\) => adopt\(true\)\}/);
  assert.match(card, /autocomplete="new-password"/);
  assert.doesNotMatch(card, /\{@html/);
  assert.match(readFileSync('src/screens/Beacons.svelte', 'utf8'), /<ReadyToAdoptCard/);
});
