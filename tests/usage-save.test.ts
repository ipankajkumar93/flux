// Usage History "Save across reboots" (user request 2026-12-25): the UI side and the real router script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { loadUsageSave, setUsageSave } from '../src/lib/usageSave';
import { setSession } from '../src/lib/ubus';

const HELPER = '/usr/libexec/flux/usage-save';

function uiRouter(flux: Record<string, Record<string, unknown>>, execCode = 0) {
  const state = { cron: '0 4 * * * /usr/bin/mine\n', ran: [] as string[] };
  const router = createMockRouter({
    uci: { flux } as never,
    handlers: {
      'file.read': () => ({ data: state.cron }),
      'file.write': (p: Record<string, unknown>) => {
        state.cron = String(p.data);
        return {};
      },
      'file.exec': (p: Record<string, unknown>) => {
        const args = (p.params ?? []) as string[];
        if (p.command === HELPER) {
          state.ran.push(args.join(' '));
          return { code: execCode, stdout: '', stderr: execCode ? 'no space' : '' };
        }
        return { code: 0, stdout: '' };
      }
    }
  });
  setSession('a'.repeat(32));
  return { router, state };
}

test('off by default; on writes the option, one cron line and the first copy; off removes all three', async () => {
  const { router, state } = uiRouter({ monitor: { '.type': 'monitor' } });
  try {
    assert.equal(await loadUsageSave(), false);
    await setUsageSave(true);
    assert.equal(router.uci.flux?.usage?.persist, '1');
    assert.equal(await loadUsageSave(), true);
    assert.match(
      state.cron,
      /^0 4 \* \* \* \/usr\/bin\/mine\n23 \*\/6 \* \* \* \/usr\/libexec\/flux\/usage-save save .*# flux-usage\n$/
    );
    await setUsageSave(false);
    assert.equal(router.uci.flux?.usage?.persist, '0');
    assert.equal(state.cron, '0 4 * * * /usr/bin/mine\n');
    assert.deepEqual(state.ran, ['save', 'forget']);
  } finally {
    router.restore();
  }
});

test('a copy that failed is an error, not a success', async () => {
  const { router } = uiRouter({ usage: { '.type': 'usage', persist: '0' } }, 1);
  try {
    await assert.rejects(setUsageSave(true), /no space/);
  } finally {
    router.restore();
  }
});

test('a user who may not read the setting gets null (the card stays hidden), and nothing is written blind', async () => {
  const { router } = uiRouter({});
  try {
    router.handlers['uci.get'] = () => ubusError(6);
    assert.equal(await loadUsageSave(), null);
    await assert.rejects(setUsageSave(true));
    assert.ok(!router.calls.some((c) => c.object === 'uci' && (c.method === 'set' || c.method === 'add')));
  } finally {
    router.restore();
  }
});

test("someone else's pending flux changes stop it", async () => {
  const { router, state } = uiRouter({ usage: { '.type': 'usage', persist: '0' } });
  try {
    router.handlers['uci.changes'] = () => ({ changes: { flux: [['set', 'monitor', 'x', '1']] } });
    await assert.rejects(setUsageSave(true), /Pending LuCI changes/);
    assert.deepEqual(state.ran, []);
  } finally {
    router.restore();
  }
});

// ---- the router script, run for real with stubbed uci / pgrep / logger ----

function device(persist: '0' | '1') {
  const dir = mkdtempSync(join(tmpdir(), 'usage-'));
  const p = (...s: string[]) => join(dir, ...s);
  for (const d of ['bin', 'ram', 'init', 'flash']) mkdirSync(p(d));
  const script = (path: string, body: string) => {
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  };
  writeFileSync(p('persist'), persist);
  writeFileSync(p('running'), '');
  script(p('bin/uci'), `cat ${p('persist')}`);
  script(p('bin/pgrep'), `grep -qx "$2" ${p('running')}`);
  script(p('bin/logger'), `echo "$3" >> ${p('log')}`);
  script(p('bin/nlbw'), 'exit 0');
  script(p('bin/sleep'), 'exit 0');
  for (const [svc, daemon] of [
    ['vnstat', 'vnstatd'],
    ['nlbwmon', 'nlbwmon']
  ])
    script(
      p('init', svc!),
      `echo "${svc} $1" >> ${p('services')}\n[ "$1" = stop ] && sed -i '/^${daemon}$/d' ${p('running')}; exit 0`
    );
  const run = (cmd: string) =>
    spawnSync('sh', [resolve('openwrt/files/usr/libexec/flux/usage-save'), cmd], {
      encoding: 'utf8',
      env: {
        PATH: `${p('bin')}:${process.env.PATH}`,
        FLUX_USAGE_VNSTAT: p('ram/vnstat/vnstat.db'),
        FLUX_USAGE_NLBW: p('ram/nlbwmon'),
        FLUX_USAGE_KEEP: p('flash/usage'),
        FLUX_USAGE_RUN: p('ram/run'),
        FLUX_USAGE_INITD: p('init')
      }
    });
  const live = (db: string, months: Record<string, string> = {}) => {
    mkdirSync(p('ram/vnstat'), { recursive: true });
    mkdirSync(p('ram/nlbwmon'), { recursive: true });
    writeFileSync(p('ram/vnstat/vnstat.db'), db);
    for (const [k, v] of Object.entries(months)) writeFileSync(p('ram/nlbwmon', k), gzipSync(v));
  };
  const reboot = () => {
    rmSync(p('ram'), { recursive: true });
    mkdirSync(p('ram'));
  };
  const saved = () => gunzipSync(readFileSync(p('flash/usage/vnstat.db.gz'))).toString();
  const db = () => readFileSync(p('ram/vnstat/vnstat.db'), 'utf8');
  return { p, run, live, reboot, saved, db };
}

test('script: off means no copy is ever written', () => {
  const d = device('0');
  d.live('totals');
  for (const cmd of ['save', 'shutdown', 'restore']) assert.equal(d.run(cmd).status, 0);
  assert.ok(!existsSync(d.p('flash/usage')));
});

test('script: totals survive a restart, and an unchanged database is not written to flash again', () => {
  const d = device('1');
  d.live('a year of totals', { '20261201.db.gz': 'dec', '20261101.db.gz': 'nov' });
  assert.equal(d.run('shutdown').status, 0);
  const inode = readdirSync(d.p('flash/usage')).join() + readFileSync(d.p('flash/usage/vnstat.db.gz')).length;
  assert.equal(d.run('save').status, 0);
  assert.equal(readdirSync(d.p('flash/usage')).join() + readFileSync(d.p('flash/usage/vnstat.db.gz')).length, inode);
  d.reboot();
  assert.equal(d.run('restore').status, 0);
  assert.equal(d.db(), 'a year of totals');
  assert.deepEqual(readdirSync(d.p('ram/nlbwmon')), ['20261101.db.gz', '20261201.db.gz']);
});

test('script: services that started first are stopped, given the saved totals and started again', () => {
  const d = device('1');
  d.live('a year of totals');
  d.run('save');
  d.reboot();
  d.live('two minutes'); // reinstalled after a firmware update, already counting
  writeFileSync(d.p('running'), 'vnstatd\n');
  assert.equal(d.run('save').status, 0); // cron came first: it must not replace the year with two minutes
  assert.equal(d.saved(), 'a year of totals');
  assert.equal(d.db(), 'a year of totals');
  assert.equal(readFileSync(d.p('services'), 'utf8'), 'vnstat stop\nvnstat start\n');
});

test('script: restore runs once per boot, so newer totals are never rolled back', () => {
  const d = device('1');
  d.live('old');
  d.run('save');
  d.live('newer');
  d.run('restore');
  assert.equal(d.db(), 'newer');
});

test('script: a damaged copy or a database in use changes nothing', () => {
  const d = device('1');
  d.live('good');
  d.run('save');
  writeFileSync(d.p('ram/vnstat/vnstat.db-journal'), 'x');
  writeFileSync(d.p('ram/vnstat/vnstat.db'), 'half written');
  assert.equal(d.run('save').status, 1);
  assert.equal(d.saved(), 'good');
  writeFileSync(d.p('flash/usage/vnstat.db.gz'), 'not gzip');
  d.reboot();
  d.live('counting');
  assert.equal(d.run('restore').status, 0);
  assert.equal(d.db(), 'counting');
});

test('script: months nlbwmon dropped go too; forget deletes the copies only when the option is off', () => {
  const d = device('1');
  d.live('x', { '20261101.db.gz': 'nov', '20261201.db.gz': 'dec' });
  d.run('save');
  rmSync(d.p('ram/nlbwmon/20261101.db.gz'));
  d.run('save');
  assert.deepEqual(readdirSync(d.p('flash/usage/nlbwmon')), ['20261201.db.gz']);
  assert.equal(d.run('forget').status, 1);
  assert.ok(existsSync(d.p('flash/usage')));
  writeFileSync(d.p('persist'), '0');
  assert.equal(d.run('forget').status, 0);
  assert.ok(!existsSync(d.p('flash/usage')));
});

test('packaging: helper and init script are installed, the order fits the services, uninstall cleans up', () => {
  const mk = readFileSync('openwrt/Makefile', 'utf8');
  assert.match(mk, /INSTALL_BIN\) \.\/files\/usr\/libexec\/flux\/usage-save /);
  assert.match(mk, /INSTALL_BIN\) \.\/files\/etc\/init\.d\/flux-usage /);
  assert.match(mk, /# flux-usage\\\|/);
  assert.match(mk, /uci -q delete flux\.usage/);
  const init = readFileSync('openwrt/files/etc/init.d/flux-usage', 'utf8');
  assert.match(init, /^START=59$/m); // vnstat and nlbwmon: START=60
  assert.match(init, /^STOP=60$/m); // vnstat: STOP=50, umount: K90
  const acl = readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8');
  assert.deepEqual(acl.match(/usage-save [^"]*/g), ['usage-save save', 'usage-save forget']);
});
