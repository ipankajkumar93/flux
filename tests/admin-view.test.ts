// Administration page split out in U-R5r: field checks and the HTTPS redirect rollback hand-off.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { SysCfg } from '../src/lib/system';
import {
  adminPasswordProblem,
  hostnameChangeProblem,
  ntpServerList,
  parseSchedTime,
  schedTimeText,
  sshPortProblem
} from '../src/lib/adminView';
import { HTTPS_ROLLBACK_SEC, httpsRedirectRun, type AdminDeps } from '../src/lib/adminRun';

function fake(fail = false) {
  const calls: unknown[] = [];
  const toasts: string[] = [];
  const deps = {
    setHttpsRedirect: async (on: boolean) => {
      if (fail) throw new Error('uhttpd not installed');
      calls.push(['set', on]);
    },
    startRollbackConfirm: (label: string, opts: Record<string, unknown>) => calls.push([label, opts]),
    toast: (m: string, k?: string) => void toasts.push(`${k}:${m}`)
  };
  return { deps: deps as unknown as AdminDeps, calls, toasts };
}

test('HTTPS redirect on from http:// moves the page to https:// under a 120 s uhttpd rollback', async () => {
  const f = fake();
  let reverted = 0;
  assert.equal(await httpsRedirectRun(true, 'http:', () => reverted++, f.deps), true);
  assert.deepEqual(f.calls[0], ['set', true]);
  const [label, opts] = f.calls[1] as [string, Record<string, unknown>];
  assert.equal(label, 'HTTPS redirect on');
  assert.equal(opts.timeout, HTTPS_ROLLBACK_SEC);
  assert.equal(HTTPS_ROLLBACK_SEC, 120);
  assert.deepEqual(opts.configs, ['uhttpd']);
  assert.equal(opts.newProtocol, 'https:');
  assert.equal((opts.warnings as string[]).length, 1);
  (opts.onRevert as () => void)();
  assert.equal(reverted, 1);
});

test('HTTPS redirect off, or on from an https:// page: no protocol hand-off, no warning', async () => {
  for (const [want, proto] of [
    [false, 'http:'],
    [true, 'https:']
  ] as const) {
    const f = fake();
    await httpsRedirectRun(want, proto, () => {}, f.deps);
    const opts = (f.calls[1] as [string, Record<string, unknown>])[1];
    assert.equal(opts.newProtocol, undefined);
    assert.deepEqual(opts.warnings, []);
  }
});

test('HTTPS redirect failure: reason shown, no confirm started', async () => {
  const f = fake(true);
  assert.equal(await httpsRedirectRun(true, 'http:', () => {}, f.deps), false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.toasts, ['error:uhttpd not installed']);
});

test('field checks', () => {
  const cfg = { hostname: 'bad name!' } as SysCfg;
  assert.equal(hostnameChangeProblem(cfg, JSON.stringify(cfg)), '', 'unchanged name kept');
  assert.notEqual(hostnameChangeProblem(cfg, JSON.stringify({ hostname: 'OpenWrt' })), '');
  assert.deepEqual(ntpServerList(' 0.pool.ntp.org, 192.168.1.1 '), {
    servers: ['0.pool.ntp.org', '192.168.1.1'],
    problem: ''
  });
  assert.equal(ntpServerList('ok.example bad_host!').problem, '"bad_host!" is not a valid NTP server name or address');
  assert.equal(adminPasswordProblem('Str0ng-passw0rd!', 'other'), 'Passwords do not match');
  assert.notEqual(adminPasswordProblem('x', 'x'), '');
  assert.equal(adminPasswordProblem('Str0ng-passw0rd!', 'Str0ng-passw0rd!'), '');
  assert.equal(sshPortProblem('22'), '');
  assert.equal(sshPortProblem('70000'), 'SSH port must be between 1 and 65535');
});

test('scheduled reboot time', () => {
  assert.equal(schedTimeText({ hour: 4, minute: 5 }), '04:05');
  assert.deepEqual(parseSchedTime('23:59'), { hour: 23, minute: 59 });
  // Never turned into another time: an emptied field used to save a restart at midnight.
  assert.deepEqual(parseSchedTime('99:99'), { hour: NaN, minute: NaN });
  assert.deepEqual(parseSchedTime(''), { hour: NaN, minute: NaN });
  assert.equal(schedTimeText(parseSchedTime('')), '');
});
