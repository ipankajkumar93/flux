// HW-53 (HIL R1/R2, Medium): after an AP changed its LAN address, the Gateway's flux.mesh `nodes`
// kept its old address from /etc/flux/mesh-peers.json forever, as an offline ghost next to the real
// node (same MAC). The helper now drops a cached offline node whose MAC is online at another address
// in the same answer, and heals the cache file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const MESH = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
const BLOCK = MESH.slice(MESH.indexOf('// HW-53 begin'), MESH.indexOf('// HW-53 end'));

interface Node {
  ip: string;
  mac: string;
  online: boolean;
  self: boolean;
}
type Drop = (list: Node[], cache: Record<string, unknown>, cachedIps: Record<string, boolean>) => Node[];

/** Runs the helper's own ucode function in Node (it uses only syntax both languages share). */
const dropMovedGhosts = runInNewContext(`${BLOCK}\ndropMovedGhosts;`, {
  length: (x: unknown[]) => x.length,
  uc: (s: string) => s.toUpperCase(),
  push: (a: unknown[], v: unknown) => a.push(v)
}) as Drop;

const MAC = '48:8C:78:8A:E4:79';
const node = (ip: string, mac: string, online: boolean, self = false): Node => ({ ip, mac, online, self });

test('HW-53: a moved AP: the offline cached old address is dropped from the answer and the cache', () => {
  const cache: Record<string, unknown> = { '192.168.1.5': { mac: MAC.toLowerCase() }, '192.168.1.2': { mac: MAC } };
  const out = dropMovedGhosts(
    [
      node('192.168.1.1', '', true, true),
      node('192.168.1.2', MAC, true),
      node('192.168.1.5', MAC.toLowerCase(), false)
    ],
    cache,
    { '192.168.1.5': true }
  );
  assert.deepEqual(
    Array.from(out, (n) => n.ip),
    ['192.168.1.1', '192.168.1.2']
  );
  assert.deepEqual(Object.keys(cache), ['192.168.1.2'], 'cache healed');
});

test('HW-53: kept when the MAC is empty, when both are offline, for the self node, and for live or non-cached nodes', () => {
  const cache: Record<string, unknown> = { a: {}, b: {}, c: {}, d: {} };
  const list = [
    node('self', MAC, false, true), // self is never dropped, even offline with a MAC online elsewhere
    node('a', '', false), // empty MAC: cannot tell
    node('b', '02:00:00:00:00:0B', false), // both offline: which is current is unknown
    node('b2', '02:00:00:00:00:0B', false),
    node('c', MAC, true), // live
    node('d', '02:00:00:00:00:0D', false), // offline, MAC not seen online elsewhere
    node('e', MAC, false) // same MAC as an online node, but not a cache entry (umdns): left alone
  ];
  const out = dropMovedGhosts(list, cache, { a: true, b: true, b2: true, d: true, self: true });
  assert.deepEqual(
    Array.from(out, (n) => n.ip),
    list.map((n) => n.ip)
  );
  assert.deepEqual(Object.keys(cache), ['a', 'b', 'c', 'd']);
});

test('HW-53: the filter runs after every live record (umdns, cache, ident) and before the cache is written', () => {
  const ctrl = MESH.slice(
    MESH.indexOf('let cachedIps = {};'),
    MESH.indexOf('} else if (selfRole == "agent" && selfGw && !seenIps[selfGw])')
  );
  const identLoop = ctrl.indexOf('for (let ip, live in ident)');
  const filter = ctrl.indexOf('nodes = dropMovedGhosts(nodes, peersCache, cachedIps);');
  const write = ctrl.indexOf('let nextCacheStr = sprintf');
  assert.ok(identLoop > 0 && filter > identLoop && write > filter);
  assert.match(ctrl, /nodes\[length\(nodes\)\] = rec;\n\t+cachedIps\[ip\] = true;/, 'cache-loop nodes are marked');
  // Flash wear: /etc is written only when the content changed.
  assert.match(
    ctrl,
    /if \(nextCacheStr != prevCacheStr\) \{\n\t+writefile\("\/etc\/flux\/mesh-peers\.json", nextCacheStr\);/
  );
  // Inside a shell single-quoted ucode -e '...': an apostrophe would end the script.
  assert.doesNotMatch(BLOCK, /'/);
});

/** Optional: the real `nodes` script under ucode in an OpenWrt rootfs container (podman), when present. */
const IMAGE = 'ghcr.io/openwrt/rootfs:x86_64-25.12.7';
const podman = spawnSync('podman', ['image', 'exists', IMAGE]).status === 0;

test(
  'HW-53: end to end in OpenWrt ucode (moved AP healed, both-offline kept)',
  { skip: !podman && 'podman + OpenWrt rootfs image not available' },
  () => {
    const start = MESH.lastIndexOf("ucode -e '", MESH.indexOf('let dropMovedGhosts'));
    const end = MESH.indexOf("'\n", MESH.indexOf('let dropMovedGhosts'));
    const dir = mkdtempSync(join(tmpdir(), 'hw53-'));
    writeFileSync(join(dir, 'nodes.uc'), MESH.slice(start + "ucode -e '".length, end));
    const cache = JSON.stringify({
      '192.168.1.5': { name: 'OpenWrt', ip: '192.168.1.5', mac: MAC, role: 'agent', mode: 'adopt' },
      '192.168.1.2': { name: 'OpenWrt', ip: '192.168.1.2', mac: MAC, role: 'agent', mode: 'monitor' }
    });
    writeFileSync(
      join(dir, 'run.sh'),
      [
        'set -e',
        'mkdir -p /etc/flux',
        'run() { SELF_ROLE=controller SELF_IP=192.168.1.1 SELF_NAME=GW ucode /w/nodes.uc; echo; }',
        `printf '%s' '${cache}' > /etc/flux/mesh-peers.json`,
        `IDENT_RAW='{"192.168.1.2":{"role":"agent","mode":"monitor","mesh_id":"flux","name":"OpenWrt"}}' ONLINE_IPS=192.168.1.2 CLIENTS_RAW='{"neighbors":[{"ip":"192.168.1.2","mac":"${MAC}"}]}' run`,
        'cat /etc/flux/mesh-peers.json',
        'rm -f /tmp/flux-mesh-peers.json',
        `printf '%s' '${cache}' > /etc/flux/mesh-peers.json`,
        'run'
      ].join('\n')
    );
    const out = execFileSync('podman', ['run', '--rm', '-v', `${dir}:/w:Z`, IMAGE, 'sh', '/w/run.sh'], {
      encoding: 'utf8'
    })
      .trim()
      .split('\n');
    const ips = (line: string | undefined) =>
      (JSON.parse(line ?? '{}') as { nodes: Node[] }).nodes.map((n) => n.ip).sort();
    assert.deepEqual(ips(out[0]), ['192.168.1.1', '192.168.1.2'], 'ghost gone');
    assert.deepEqual(Object.keys(JSON.parse(out[1] ?? '{}') as object), ['192.168.1.2'], 'mesh-peers.json healed');
    assert.deepEqual(ips(out[2]), ['192.168.1.1', '192.168.1.2', '192.168.1.5'], 'both offline: both kept');
  }
);

const BLOCK71 = MESH.slice(MESH.indexOf('// HW-71 begin'), MESH.indexOf('// HW-71 end'));
type Second = (l: Node[], c: Record<string, unknown>, known: Record<string, unknown>, j: (ip: string) => string) => Node[];
const dropSecondAddresses = runInNewContext(`${BLOCK71}\ndropSecondAddresses;`, {
  length: (x: unknown[]) => x.length,
  uc: (s: string) => s.toUpperCase(),
  push: (a: unknown[], v: unknown) => a.push(v)
}) as Second;

test('HW-71: an AP that answers at two addresses is listed once, at the address known from before', () => {
  const list = [node('192.168.1.1', '', true, true), node('192.168.1.222', MAC, true), node('192.168.1.2', MAC, true)];
  const ips = (l: Node[]) => [...l].map((n) => n.ip);
  const cache: Record<string, unknown> = { '192.168.1.2': {}, '192.168.1.222': {} };
  assert.deepEqual(ips(dropSecondAddresses(list, cache, { '192.168.1.2': {} }, () => 'j1')), ['192.168.1.1', '192.168.1.2']);
  assert.deepEqual(Object.keys(cache), ['192.168.1.2']);
  // Two routers behind a wireless repeater can show one MAC: their join ids differ. No join id: no proof.
  assert.equal(dropSecondAddresses(list, {}, {}, (ip) => ip).length, 3);
  assert.equal(dropSecondAddresses(list, {}, {}, () => '').length, 3);
  // A copied configuration (same join id) on another router: another MAC.
  const other = [list[1]!, node('192.168.1.3', '48:8C:78:00:00:01', true)];
  assert.equal(dropSecondAddresses(other, {}, {}, () => 'j1').length, 2);
});
