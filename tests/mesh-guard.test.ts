// U-MESH-RESTORE: restored settings that leave the router without a LAN are undone by the router itself.
// Runs the real openwrt/files-mesh/usr/libexec/flux/mesh-guard on a made-up root with fast timers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mockCall } from '../src/lib/mockUbus';
import { LEAVE_NETWORK } from '../src/lib/leaveNetwork';

const GUARD = resolve('openwrt/files-mesh/usr/libexec/flux/mesh-guard');
const MESH = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
const NAMES = ['network', 'dhcp', 'firewall', 'wireless', 'system', 'flux'];

/** A root with settings `now-*`; LAN is up when /lan-up exists or its network file has a wanted text. */
function router() {
  const root = mkdtempSync(join(tmpdir(), 'flux-guard-'));
  const bin = join(root, 'bin');
  for (const d of ['etc/config', 'etc/flux/pre-adopt', 'etc/umdns', 'etc/init.d', 'tmp', 'bin', 'sys/class/net/br-lan'])
    mkdirSync(join(root, d), { recursive: true });
  const file = (p: string) => join(root, p);
  const script = (p: string, body: string) => {
    writeFileSync(file(p), `#!/bin/sh\n${body}\n`);
    chmodSync(file(p), 0o755);
  };
  for (const n of NAMES) writeFileSync(file(`etc/config/${n}`), `now-${n}\n`);
  writeFileSync(file('etc/flux/pre-adopt/network'), 'old-network\n');
  writeFileSync(file('sys/class/net/br-lan/carrier'), '1\n');
  script(
    'bin/ubus',
    `if grep -q "$(cat '${file('good')}')" '${file('etc/config/network')}'; then echo UP; else echo DOWN; fi`
  );
  script(
    'bin/jsonfilter',
    `read -r s; case "$2" in *l3_device*) echo br-lan ;; *.up*) [ "$s" = UP ] && echo true || echo false ;; *) [ "$s" = UP ] && echo 192.168.1.2 ;; esac`
  );
  script('bin/logger', 'exit 0');
  script('etc/init.d/network', `echo "$1" >> '${file('network-calls')}'; echo 1 > '${file('sys/class/net/br-lan/carrier')}'`);
  script('etc/init.d/firewall', `echo "$1" >> '${file('firewall-calls')}'; exit 0`);
  script('etc/init.d/odhcpd', `echo "$1" >> '${file('odhcpd-calls')}'; [ "$1" != enabled ]`);
  writeFileSync(file('good'), 'now-');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FLUX_GUARD_ROOT: root,
    FLUX_GUARD_SETTLE: '0',
    FLUX_GUARD_EVERY: '0.1',
    FLUX_GUARD_LIMIT: '1'
  };
  const run = (cmd: string) => spawnSync('sh', [GUARD, cmd], { env, timeout: 20_000 }).status;
  /** What flux.mesh does between `begin` and `watch`. */
  const restore = () => {
    for (const n of NAMES) writeFileSync(file(`etc/config/${n}`), `old-${n}\n`);
    execFileSync('mv', [file('etc/flux/pre-adopt'), file('etc/flux/restore-guard/snap')]);
    writeFileSync(file('etc/flux/restore-guard/applied'), '');
  };
  return {
    file,
    run,
    restore,
    read: (p: string) => (existsSync(file(p)) ? readFileSync(file(p), 'utf8') : ''),
    has: (p: string) => existsSync(file(p)),
    done: () => rmSync(root, { recursive: true, force: true })
  };
}

test('restored settings with a working LAN stay, and the copies are dropped', () => {
  const r = router();
  try {
    assert.equal(r.run('begin'), 0);
    r.restore();
    writeFileSync(r.file('good'), 'old-');
    assert.equal(r.run('watch'), 0);
    assert.equal(r.read('etc/config/network'), 'old-network\n');
    assert.equal(r.has('etc/flux/restore-guard'), false);
    assert.equal(r.has('etc/flux/pre-adopt'), false);
    assert.equal(r.has('etc/flux/restore-failed'), false);
  } finally {
    r.done();
  }
});

test('no LAN after the restore: every file, the backup and the services come back', () => {
  const r = router();
  try {
    assert.equal(r.run('begin'), 0);
    r.restore();
    assert.equal(r.run('watch'), 0);
    for (const n of NAMES) assert.equal(r.read(`etc/config/${n}`), `now-${n}\n`, n);
    assert.equal(r.read('etc/flux/pre-adopt/network'), 'old-network\n', 'the backup can be used again');
    assert.match(r.read('etc/flux/restore-failed'), /^\d+$/m);
    assert.equal(r.has('etc/flux/restore-guard'), false);
    assert.equal(r.read('network-calls'), 'reload\n', 'the LAN came back, so no full restart');
    assert.match(r.read('firewall-calls'), /enable\nrestart/);
    assert.match(r.read('odhcpd-calls'), /stop\ndisable/, 'a service that was off is off again');
  } finally {
    r.done();
  }
});

test('LAN up but the cable or Wi-Fi link that was there before is gone: put back', () => {
  const r = router();
  try {
    assert.equal(r.run('begin'), 0);
    r.restore();
    writeFileSync(r.file('good'), '-network');
    writeFileSync(r.file('sys/class/net/br-lan/carrier'), '0\n');
    assert.equal(r.run('watch'), 0);
    assert.equal(r.read('etc/config/network'), 'now-network\n');
  } finally {
    r.done();
  }
});

test('a power cut half-way through the restore goes back at once', () => {
  const r = router();
  try {
    assert.equal(r.run('begin'), 0);
    writeFileSync(r.file('etc/config/dhcp'), 'old-dhcp\n');
    writeFileSync(r.file('good'), 'now-');
    r.run('watch');
    assert.equal(r.read('etc/config/dhcp'), 'now-dhcp\n');
    assert.ok(r.has('etc/flux/restore-failed'));
  } finally {
    r.done();
  }
});

test('no way back, no restore; joining again cancels a running check', () => {
  const r = router();
  try {
    rmSync(r.file('etc/config/network'));
    assert.notEqual(r.run('begin'), 0);
    assert.equal(r.has('etc/flux/restore-guard'), false);
    const body = MESH.slice(MESH.indexOf('\n_restore_pre_adopt_snapshot() {'));
    assert.ok(
      body.indexOf('"$MESH_GUARD" begin') < body.indexOf('cp "$SNAP_DIR/$cfg" "/etc/config/$cfg"'),
      'saved before anything is overwritten'
    );
    assert.match(body, /"\$MESH_GUARD" begin [^\n]*return 1; \}/);
    assert.equal(MESH.match(/^\t+_guard_done$/gm)?.length, 2, 'join and switch to Adopted');
  } finally {
    r.done();
  }
});

test('the screens say when nothing was restored, and why', () => {
  assert.match(
    LEAVE_NETWORK.notRestored('Left the network.', 'No LAN.'),
    /^Left the network\. .*not restored\. No LAN\.$/
  );
  const left = mockCall('flux.mesh', 'leave', { restore_snapshot: true }) as { ok: boolean; restored: boolean };
  assert.deepEqual(left, { ok: true, restored: true });
  const modal = readFileSync('src/components/beacons/BeaconsRemoveModal.svelte', 'utf8');
  assert.match(modal, /restore && r\.restored === false/);
  assert.match(readFileSync('src/components/MeshMembershipBanner.svelte', 'utf8'), /restore_failed === true/);
});
