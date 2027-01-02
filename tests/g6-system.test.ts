import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'svelte/store';
import { rebootingState } from '../src/lib/stores';
import { reboot, saveSystem, stageSystem, saveNtp, saveSsh, setAllLeds, saveRebootSchedule } from '../src/lib/system';
import { downloadBackup } from '../src/lib/firmware';
import { listPackages, installPackage } from '../src/lib/software';
import { setSmb } from '../src/lib/usb';
import { replaceMarkedCronLines, serviceActionTookEffect } from '../src/lib/services';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const idle = { active: false, startedAt: 0, reason: '' };

test('C-74: reboot overlay only after the call succeeds; fallback only when denied or missing', async () => {
  rebootingState.set(idle);
  const router = createMockRouter({ handlers: { 'system.reboot': () => ubusError(2) } });
  try {
    await assert.rejects(() => reboot());
    assert.equal(get(rebootingState).active, false, 'a refused reboot leaves no overlay');
    assert.ok(
      !router.calls.some((c) => c.object === 'file' && c.method === 'exec'),
      'no /sbin/reboot fallback on an unrelated error'
    );

    router.handlers['system.reboot'] = () => ubusError(6);
    router.handlers['file.exec'] = () => ({ code: 0 });
    await reboot();
    assert.ok(
      router.calls.some((c) => c.object === 'file' && c.method === 'exec' && c.params.command === '/sbin/reboot'),
      'fallback when denied'
    );
    assert.equal(get(rebootingState).active, true);
  } finally {
    rebootingState.set(idle);
    router.restore();
  }
});

test('C-74: backup archive is removed from /tmp when the download fails', async () => {
  const router = createMockRouter({
    handlers: { 'file.exec': () => ({ code: 0 }) },
    fetchRoutes: [{ match: (u) => u.includes('cgi-download'), respond: () => new Response('x', { status: 500 }) }]
  });
  try {
    await assert.rejects(() => downloadBackup());
    assert.ok(
      router.calls.some((c) => c.object === 'file' && c.method === 'exec' && c.params.command === 'rm'),
      'rm -f ran'
    );
  } finally {
    router.restore();
  }
});

test('C-75: missing exec code is not success; kmod-8021q keeps its name; a timed-out install is confirmed from the list', async () => {
  let installed = false;
  const router = createMockRouter({
    handlers: {
      'file.exec': (p) => {
        const params = (p.params as string[]) ?? [];
        if (p.command === 'apk' && params[0] === 'list') {
          return {
            code: 0,
            stdout:
              'kmod-8021q-6.12.1-r1 x86_64 {linux}\nbusybox-1.37.0-r5 x86_64\n' +
              (installed ? 'tailscale-1.80.0-r1 x86_64\n' : '')
          };
        }
        if (p.command === 'apk' && params[0] === 'add') {
          installed = true;
          return ubusError(7);
        }
        return {};
      }
    }
  });
  try {
    const l = await listPackages();
    assert.deepEqual(l.packages.map((p) => p.name).sort(), ['busybox', 'kmod-8021q']);
    assert.equal(l.packages.find((p) => p.name === 'kmod-8021q')?.version, '6.12.1-r1');
    const r = await installPackage('apk', 'tailscale', undefined, { polls: 2, pollMs: 1 });
    assert.equal(r.ok, true, 'timeout while apk kept running, then it shows as installed');
    router.handlers['file.exec'] = () => ({}); // no code at all
    assert.equal((await installPackage('apk', 'x1')).ok, false, 'no exit code is not success');
  } finally {
    router.restore();
  }
});

test('C-76: hostname, NTP server and SSH port are validated in the lib', async () => {
  const router = createMockRouter({
    uci: { system: { '@system[0]': { '.type': 'system', hostname: 'r' } }, dropbear: { main: { '.type': 'dropbear' } } }
  });
  try {
    const c = { id: '@system[0]', hostname: 'bad_name', timezone: 'UTC', zonename: 'UTC' };
    await assert.rejects(() => saveSystem(c, { ...c, hostname: 'r' }));
    await assert.rejects(() => stageSystem({ ...c, hostname: '-x' }));
    assert.ok(!router.calls.some((x) => x.object === 'uci' && x.method === 'set'), 'nothing staged');
    await assert.rejects(() => saveNtp(true, ['pool.ntp.org', 'bad host;rm']), /not a valid NTP/);
    const ssh = { id: 'main', installed: true, port: '70000', passwordAuth: true, rootPasswordAuth: true, keys: '' };
    await assert.rejects(() => saveSsh(ssh), /port/);
    await saveSsh({ ...ssh, port: '2222' });
    const apply = router.calls.find((x) => x.object === 'uci' && x.method === 'apply');
    assert.ok(apply && apply.params.rollback === true, 'SSH change applied with rollback');
  } finally {
    router.restore();
  }
});

test('C-76: night mode restores each LED trigger', async () => {
  const router = createMockRouter({
    uci: {
      system: {
        a: { '.type': 'led', name: 'A', sysfs: 'a:x', trigger: 'heartbeat', default: '1' },
        b: { '.type': 'led', name: 'B', sysfs: 'b:x', trigger: 'netdev', default: '1', dev: 'wan' }
      }
    },
    handlers: { 'rc.init': () => ({}) }
  });
  try {
    await setAllLeds(false);
    assert.equal(router.uci.system.a.trigger, 'none');
    await setAllLeds(true);
    assert.equal(router.uci.system.a.trigger, 'heartbeat');
    assert.equal(router.uci.system.b.trigger, 'netdev');
    assert.equal(router.uci.system.b.dev, 'wan');
    assert.equal(router.uci.system.a.flux_prev_trigger, undefined);
  } finally {
    router.restore();
  }
});

test('C-78: SMB share is read-only by default; write is an explicit opt-in', async () => {
  const router = createMockRouter({
    uci: { ksmbd: {} },
    stats: { '/mnt/sda1': { type: 'directory' } },
    handlers: { 'file.exec': () => ({ code: 0 }) }
  });
  try {
    await setSmb(true, '/mnt/sda1', null, 'ksmbd');
    const sec = Object.values(router.uci.ksmbd)[0] as Record<string, string>;
    assert.equal(sec.read_only, 'yes');
    assert.equal(sec.force_root, undefined);
    assert.equal(sec.create_mask, '0644');
    const id = Object.keys(router.uci.ksmbd)[0]!;
    await setSmb(true, '/mnt/sda1', id, 'ksmbd', true);
    assert.equal(router.uci.ksmbd[id].read_only, 'no');
    assert.equal(router.uci.ksmbd[id].force_root, '1');
  } finally {
    router.restore();
  }
});

test('C-79: one crontab writer; marker lines swapped, everything else kept', async () => {
  const cur = 'MAILTO=""\n0 4 * * * /sbin/reboot # flux-reboot\n30 2 * * 0 /usr/bin/backup.sh\n';
  assert.equal(
    replaceMarkedCronLines(cur, ['# flux-reboot'], ['0 5 * * * /sbin/reboot # flux-reboot']),
    'MAILTO=""\n30 2 * * 0 /usr/bin/backup.sh\n0 5 * * * /sbin/reboot # flux-reboot\n'
  );
  assert.equal(replaceMarkedCronLines('0 4 * * * /sbin/reboot # flux-reboot\n', ['# flux-reboot'], []), '');
  for (const f of ['src/lib/system.ts', 'src/lib/monitor.ts']) {
    assert.doesNotMatch(
      readFileSync(f, 'utf8'),
      /'file', 'write', \{ path: CRON_PATH/,
      `${f} uses the shared crontab helper`
    );
  }
  const router = createMockRouter({
    files: { '/etc/crontabs/root': cur },
    handlers: { 'file.exec': () => ({ code: 0 }) }
  });
  try {
    await saveRebootSchedule({ enabled: false, hour: 4, minute: 0, day: '*' });
    assert.equal(router.files['/etc/crontabs/root'], 'MAILTO=""\n30 2 * * 0 /usr/bin/backup.sh\n');
  } finally {
    router.restore();
  }
});

test('C-79: service action is re-checked; log poll and remove button are guarded', () => {
  assert.equal(serviceActionTookEffect('start', { name: 'x', desc: '', enabled: true, running: false }), false);
  assert.equal(serviceActionTookEffect('stop', { name: 'x', desc: '', enabled: true, running: false }), true);
  assert.match(readFileSync('src/screens/SystemLog.svelte', 'utf8'), /logInFlight/);
  assert.match(
    readFileSync('src/screens/Software.svelte', 'utf8'),
    /async function confirmRemove\(\) \{[\s\S]*?\} finally \{\s*pkgBusy = false;\s*\}\s*\}\s*<\/script>/
  );
});

// Lead review (C-76): an unchanged hostname set in LuCI must not block saving the time zone.
test('C-76 stageSystem accepts an unchanged LuCI hostname but rejects a new invalid one', async () => {
  const { stageSystem } = await import('../src/lib/system');
  const { createMockRouter: mk } = await import('./helpers/mockRouter');
  const router = mk({
    uci: { system: { sys: { '.type': 'system', hostname: 'my_router', zonename: 'UTC', timezone: 'UTC0' } } }
  });
  try {
    await stageSystem({
      id: 'sys',
      hostname: 'my_router',
      zonename: 'Europe/Berlin',
      timezone: 'CET-1CEST,M3.5.0,M10.5.0/3'
    });
    assert.equal(router.uci.system.sys.zonename, 'Europe/Berlin');
    await assert.rejects(() => stageSystem({ id: 'sys', hostname: 'new_name', zonename: 'UTC', timezone: 'UTC0' }));
  } finally {
    router.restore();
  }
});

test('HW-86: saving one setting does not write back an old value of the other', async () => {
  const loaded = { id: 'sys', hostname: 'old', zonename: 'UTC', timezone: 'UTC0' };
  const berlin = { zonename: 'Europe/Berlin', timezone: 'CET-1CEST,M3.5.0,M10.5.0/3' };
  const router = createMockRouter({ uci: { system: { sys: { '.type': 'system', ...loaded, hostname: 'renamed-in-luci' } } } });
  const sets = () => router.calls.filter((x) => x.object === 'uci' && x.method === 'apply').length;
  try {
    const now = await saveSystem({ ...loaded, ...berlin }, loaded);
    assert.equal(router.uci.system.sys.hostname, 'renamed-in-luci');
    assert.equal(router.uci.system.sys.zonename, 'Europe/Berlin');
    assert.deepEqual(now, { id: 'sys', hostname: 'renamed-in-luci', ...berlin }, 'the page shows what the router has');
    await saveSystem({ ...loaded, hostname: 'mine' }, loaded);
    assert.equal(router.uci.system.sys.hostname, 'mine', 'a name the person typed is saved');
    assert.equal(router.uci.system.sys.timezone, berlin.timezone, 'and the newer time zone stays');
    const before = sets();
    await saveSystem({ ...loaded, hostname: 'mine' }, loaded);
    assert.equal(sets(), before, 'already so on the router: no empty apply');
  } finally {
    router.restore();
  }
});
