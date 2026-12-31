// S-28, S-30: commands with a free argument reach the router only through /usr/libexec/flux/run, which
// accepts the exact forms Flux uses. The script runs for real here, with stand-ins for the tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockRouter, ubusError, type MockRouter } from './helpers/mockRouter';
import { RUN_HELPER, helperArgs } from '../src/lib/runHelper';
import { execFile } from '../src/lib/exec';
import { installPackage, removePackage, searchAvailablePackages } from '../src/lib/software';
import { setTailscaleOptions } from '../src/lib/tailscale';
import { testWanPing } from '../src/lib/wan';

const dir = mkdtempSync(join(tmpdir(), 'flux-run-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const src = readFileSync('openwrt/files/usr/libexec/flux/run', 'utf8');
assert.match(src, /^PATH=\/usr\/sbin:\/usr\/bin:\/sbin:\/bin$/m, 'fixed PATH: rpcd callers cannot swap a tool');
assert.match(src, /^WORLD=\/etc\/apk\/world$/m);
const world = join(dir, 'world');
writeFileSync(world, '');
writeFileSync(join(dir, 'run'), src.replace(/^PATH=.*$/m, `PATH=${dir}`).replace(/^WORLD=.*$/m, `WORLD=${world}`));
for (const t of ['apk', 'ping', 'nslookup', 'tailscale', 'etherwake', 'ether-wake']) {
  writeFileSync(join(dir, t), `#!/bin/sh\nprintf '[%s]' ${t} "$@"\n`);
  chmodSync(join(dir, t), 0o755);
}
const run = (...args: string[]) => {
  const r = spawnSync('/bin/sh', [join(dir, 'run'), ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

test('the forms Flux uses run with their arguments unchanged', () => {
  for (const args of [
    ['apk', 'add', 'luci-app-sqm'],
    ['apk', 'del', 'kmod-usb3'],
    ['apk', 'search', 'libstdc++6'],
    ['apk', 'add', '--upgrade', 'pbr'],
    ['apk', 'add', '--simulate', '--upgrade', 'pbr'],
    ['ping', '-c', '3', '-w', '5', '1.1.1.1'],
    ['ping', '-c', '4', '-w', '6', 'fe80::1%br-lan'],
    ['ping', '-c', '4', '-W', '2', '-w', '6', '1.1.1.1'],
    ['nslookup', 'one.one.one.one'],
    ['etherwake', '-i', 'br-lan.10', 'AA:BB:CC:00:00:01'],
    ['ether-wake', '-i', 'br-lan', 'aa:bb:cc:00:00:01'],
    ['tailscale', 'set', '--accept-routes', '--advertise-routes=192.168.1.0/24,fd00::/64', '--advertise-exit-node'],
    ['tailscale', 'set', '--accept-routes', '--advertise-exit-node=false']
  ]) {
    const r = run(...args);
    assert.equal(r.code, 0, args.join(' ') + r.err);
    assert.equal(r.out, args.map((a) => `[${a}]`).join(''));
  }
});

test('everything else is refused and no tool starts', () => {
  for (const args of [
    [],
    ['apk'],
    ['apk', 'add'],
    ['apk', 'add', ''],
    ['apk', 'add', '--allow-untrusted'],
    ['apk', 'add', 'x', '--allow-untrusted'],
    ['apk', 'add', 'x --allow-untrusted'],
    ['apk', 'add', '/tmp/evil.apk'],
    ['apk', 'add', 'x\ny'],
    ['apk', 'add', '--allow-untrusted', '--upgrade', 'x'],
    ['apk', 'add', '--upgrade', '--root=/tmp'],
    ['apk', 'del', 'dnsmasq', 'dropbear'],
    ['apk', 'fix', 'x'],
    ['ping', '-c', '3', '-w', '5', '-f'],
    ['ping', '-c', '4', '-W', '2', '-w', '6', '-f'],
    ['ping', '-c', '4', '-W', '2', '-w', '999', '1.1.1.1'],
    ['ping', '-c', '4', '-W', '2', '1.1.1.1'],
    ['ping', '-c', '3', '-w', '5', '1.1.1.1', '-f'],
    ['ping', '-c 3', '-w', '5', '1.1.1.1'],
    ['ping', '-c', '9999', '-w', '5', '1.1.1.1'],
    ['etherwake', '-i', 'br-lan'],
    ['etherwake', '-i', '-D', 'AA:BB:CC:00:00:01'],
    ['etherwake', '-i', 'br-lan', 'AA:BB:CC:00:00:01', '-p', '1.2.3.4'],
    ['etherwake', '-i', 'br-lan', 'AA:BB:CC:00:00:0'],
    ['etherwake', '-i', 'br-lan', 'AA:BB:CC:00:00:0:'],
    ['etherwake', '-i', 'br-lan', 'host.example'],
    ['nslookup', '-debug'],
    ['nslookup', 'a', 'b'],
    ['nslookup', 'a;id'],
    ['nslookup', '$(id)'],
    ['tailscale', 'up'],
    ['tailscale', 'set', '--ssh'],
    ['tailscale', 'set', '--accept-routes', '--ssh'],
    ['tailscale', 'set', '--accept-routes', '--exit-node=1.2.3.4'],
    ['tailscale', 'set', '--accept-routes', '--advertise-routes=1.2.3.0/24 --ssh'],
    ['sh', '-c', 'id'],
    ['../../bin/sh', 'x']
  ]) {
    const r = run(...args);
    assert.equal(r.code, 64, JSON.stringify(args));
    assert.equal(r.out, '', JSON.stringify(args));
  }
  const missing = run('traceroute', '-m', '15', '-w', '2', 'openwrt.org');
  assert.equal(missing.code, 127, 'a tool that is not installed is reported as such');
  const missingFast = run('traceroute', '-m', '15', '-q', '1', '-w', '1', 'openwrt.org');
  assert.equal(missingFast.code, 127, 'fast traceroute form is permitted');
  assert.equal(run('traceroute', '-m', '15', '-q', '99', '-w', '1', 'openwrt.org').code, 64, 'arbitrary -q refused');
});

test('only commands with a free argument go through the helper; updating Flux itself does not', () => {
  assert.deepEqual(helperArgs('/usr/bin/apk', ['add', '--upgrade', 'pbr']), ['apk', 'add', '--upgrade', 'pbr']);
  assert.deepEqual(helperArgs('ping', ['-c', '3']), ['ping', '-c', '3']);
  assert.deepEqual(helperArgs('/usr/sbin/tailscale', ['set', '--ssh']), ['tailscale', 'set', '--ssh']);
  for (const n of ['flux', 'flux-full', 'flux-mesh']) assert.equal(helperArgs('apk', ['add', '--upgrade', n]), null);
  for (const p of [['update'], ['list', '--installed'], ['list', '--upgradable']])
    assert.equal(helperArgs('apk', p), null);
  assert.equal(helperArgs('/usr/sbin/tailscale', ['status', '--json']), null);
  assert.equal(helperArgs('/etc/init.d/cron', ['restart']), null);
});

const execs = (r: MockRouter) =>
  r.calls
    .filter((c) => c.object === 'file' && c.method === 'exec')
    .map((c) => [String(c.params.command), ...((c.params.params as string[] | undefined) ?? [])].join(' '));

test('software, ping and Tailscale use the helper on a current router', async () => {
  const router = createMockRouter({ runHelper: true, stats: { '/usr/sbin/tailscale': { type: 'file' } } });
  try {
    await searchAvailablePackages('apk', 'sqm');
    await installPackage('apk', 'htop', undefined, { polls: 1, pollMs: 1 });
    await removePackage('apk', 'htop');
    await testWanPing('1.1.1.1');
    await setTailscaleOptions('192.168.1.0/24, 10.0.0.0/8', true);
    const all = execs(router);
    for (const want of [
      'apk search sqm',
      'apk add htop',
      'apk del htop',
      'ping -c 3 -w 5 1.1.1.1',
      'tailscale set --accept-routes --advertise-routes=192.168.1.0/24,10.0.0.0/8 --advertise-exit-node'
    ]) {
      assert.ok(all.includes(`${RUN_HELPER} ${want}`), want);
    }
    assert.ok(!all.some((c) => /^\S*(apk (add|del|search)|ping|tailscale)/.test(c)), 'nothing bypasses it');
  } finally {
    router.restore();
  }
});

test('an older beacon gets the plain command; a timeout is never run twice', async () => {
  const older = createMockRouter();
  try {
    assert.equal((await execFile('/bin/ping', ['-c', '3', '-w', '5', '1.1.1.1'])).ok, true);
    assert.deepEqual(execs(older), ['/bin/ping -c 3 -w 5 1.1.1.1']);
  } finally {
    older.restore();
  }
  const slow = createMockRouter({ handlers: { 'file.exec': () => ubusError(7) }, runHelper: true });
  try {
    await assert.rejects(execFile('apk', ['add', 'htop'], { retries: 0 }));
    assert.deepEqual(execs(slow), [`${RUN_HELPER} apk add htop`], 'the install may still be running');
  } finally {
    slow.restore();
  }
});

test('Tailscale options: a wrong subnet is explained and nothing is sent', async () => {
  const router = createMockRouter({ runHelper: true, stats: { '/usr/sbin/tailscale': { type: 'file' } } });
  try {
    for (const bad of ['192.168.1.1', '192.168.1.0/24 --ssh', 'lan']) {
      await assert.rejects(setTailscaleOptions(bad, false), /is not a subnet/, bad);
    }
    assert.deepEqual(execs(router), []);
  } finally {
    router.restore();
  }
});

test('the ACL has no open-ended package, ping or Tailscale permission left, and the package ships the helper', () => {
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as {
    flux: { write: { file: Record<string, string[]> } };
  };
  const open = Object.keys(acl.flux.write.file).filter((k) => /(apk|ping|traceroute|nslookup|tailscale).*\*/.test(k));
  assert.deepEqual(open, []);
  assert.match(readFileSync('openwrt/Makefile', 'utf8'), /INSTALL_BIN\) \.\/files\/usr\/libexec\/flux\/run /);
  assert.match(readFileSync('scripts/hil/deploy.sh', 'utf8'), /flux\/run \/usr\/libexec\/flux\/run 755/);
});

// Regression (HW-78, HIL 2026-12-29): with the feed out of reach apk left the name in /etc/apk/world, and the next
// package job failed because of it. This apk does the same: it writes the name first, then installs or fails.
test('HW-78: a failed install takes its own name out of the list again, and nothing else', () => {
  const real = readFileSync(join(dir, 'apk'), 'utf8');
  const log = join(dir, 'log');
  const add = (before: string, o: { fails?: boolean; installed?: boolean } = {}) => {
    writeFileSync(world, before);
    writeFileSync(log, '');
    writeFileSync(
      join(dir, 'apk'),
      `#!/bin/sh
echo "$*" >>${log}
case "$1" in
add) echo "$2" >>${world}; echo "ERROR: feed"; exit ${o.fails ? 4 : 0} ;;
info) exit ${o.installed ? 0 : 1} ;;
esac
`
    );
    const r = run('apk', 'add', 'tree');
    return { ...r, calls: readFileSync(log, 'utf8').trim().split('\n') };
  };
  try {
    const failed = add('flux\n', { fails: true });
    assert.equal(failed.code, 4, "apk's own exit code");
    assert.match(failed.out, /ERROR: feed/, "apk's own words");
    assert.deepEqual(failed.calls, ['add tree', 'info -e tree', 'del tree']);
    assert.deepEqual(add('flux\n').calls, ['add tree'], 'installed: nothing to take out');
    for (const before of ['tree\n', 'flux\ntree', 'tree=2.0-r1\n', 'tree~2\n', 'tree@edge\n', 'tree>1\n'])
      assert.deepEqual(add(before, { fails: true }).calls, ['add tree'], `was wanted before: ${before}`);
    assert.deepEqual(add('tree-sitter\n', { fails: true }).calls.at(-1), 'del tree', 'another package with a longer name');
    const script = add('flux\n', { fails: true, installed: true });
    assert.deepEqual(script.calls, ['add tree', 'info -e tree'], 'installed although a script of it failed: it stays');
  } finally {
    writeFileSync(join(dir, 'apk'), real);
  }
});
