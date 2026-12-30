// HW-85: Flux says when a router has no root password, for this router and for every access point.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { auditRouterSnapshot, type FleetAuditReport, type RouterRawSnapshot } from '../src/lib/audit';
import {
  apsWithoutPassword,
  hasNoRootPassword,
  NO_ROOT_PASSWORD,
  noteRootPasswords,
  refreshRootPassword,
  rootPasswordMissing,
  rootPasswordSet
} from '../src/lib/rootPassword';
import { setPassword } from '../src/lib/system';
import { alertRoutersOf } from '../src/lib/topbarView';
import { logout } from '../src/lib/ubus';
import { createMockRouter, ubusError } from './helpers/mockRouter';

/** A router with this root password. Like rpcd, it accepts everything while none is set. */
const routerWith = (state: { password: string }) =>
  createMockRouter({
    handlers: {
      'session.login': (p) =>
        !state.password || p.password === state.password
          ? { ubus_rpc_session: '0123456789abcdef0123456789abcdef', data: { username: 'root' } }
          : ubusError(6),
      'luci.setPassword': (p) => {
        state.password = String(p.password);
        return { result: true };
      }
    }
  });

test('the empty password is tried, because without one the router accepts any', async () => {
  const asked: string[][] = [];
  const client = (answer: boolean | Error) => ({
    checkPassword: (user: string, password: string) => {
      asked.push([user, password]);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    }
  });
  assert.equal(await hasNoRootPassword(client(true)), true);
  assert.equal(await hasNoRootPassword(client(false)), false);
  assert.equal(await hasNoRootPassword(client(new Error('timeout'))), null, 'not answered is not "no password"');
  assert.deepEqual(asked, Array(3).fill(['root', '']));
});

test('the notice: on without a password, off once one is set, never carried over a logout', async () => {
  const state = { password: '' };
  const router = routerWith(state);
  try {
    await refreshRootPassword();
    assert.equal(get(rootPasswordMissing), true);
    await setPassword('New-Pass-5678');
    assert.equal(get(rootPasswordMissing), false, 'at once, without a reload');
    await refreshRootPassword();
    assert.equal(get(rootPasswordMissing), false);
    state.password = '';
    await refreshRootPassword();
    assert.equal(get(rootPasswordMissing), true, 'taken away in LuCI or over SSH');
    await logout();
    assert.equal(get(rootPasswordMissing), false);
  } finally {
    router.restore();
  }
});

test('Config Health: critical on every kind of router, and only when it is known', () => {
  const found = (role: RouterRawSnapshot['role'], noRootPassword?: boolean) =>
    auditRouterSnapshot(
      { ip: '192.168.1.2', name: 'ap', role, ...(noRootPassword === undefined ? {} : { noRootPassword }) },
      { gatewayIp: '192.168.1.1' }
    ).findings.filter((f) => f.ruleId === NO_ROOT_PASSWORD);
  for (const role of ['gateway', 'adopt', 'monitor'] as const) {
    const [f] = found(role, true);
    assert.equal(f?.severity, 'critical', role);
    assert.equal(f?.fixable, false, 'only the owner can choose a password');
    assert.deepEqual([found(role, false), found(role)], [[], []], role);
  }
});

test('the bell: a scan notes each access point; it stays until that router has a password', () => {
  const gw = { ip: '192.168.1.1', name: 'gw', noRootPassword: true };
  const ap = { ip: '192.168.1.2', name: 'attic', noRootPassword: true };
  noteRootPasswords([gw, ap, { ip: '192.168.1.3', name: 'safe', noRootPassword: false }], gw.ip);
  assert.equal(get(rootPasswordMissing), true);
  assert.deepEqual(get(apsWithoutPassword), { '192.168.1.2': 'attic' });
  noteRootPasswords(
    [
      { ip: gw.ip, name: 'gw' },
      { ip: ap.ip, name: 'attic' }
    ],
    gw.ip
  );
  assert.equal(get(rootPasswordMissing), true, 'no answer keeps it');
  assert.deepEqual(get(apsWithoutPassword), { '192.168.1.2': 'attic' }, 'not signed in or offline keeps it');
  rootPasswordSet(ap.ip);
  assert.deepEqual(get(apsWithoutPassword), {});
  assert.equal(get(rootPasswordMissing), true, "the access point's password is not this router's");
  noteRootPasswords([gw, ap], gw.ip);
  noteRootPasswords([gw], gw.ip);
  assert.deepEqual(get(apsWithoutPassword), {}, 'left the mesh');
  rootPasswordSet();
  assert.equal(get(rootPasswordMissing), false);
});

test('the bell counts a missing password once, not again as a Config Health finding', () => {
  const report = (findings: object[]) =>
    ({ routers: [{ ip: '192.168.1.1', name: 'gw', role: 'gateway', findings }] }) as unknown as FleetAuditReport;
  const none = { outOfSyncIps: [], outOfSyncNames: {} };
  const missing = { ruleId: NO_ROOT_PASSWORD, title: 'No router password is set' };
  assert.deepEqual(alertRoutersOf(report([missing]), none), []);
  const [row] = alertRoutersOf(report([missing, { ruleId: 'x', title: 'Other' }]), none);
  assert.deepEqual([row?.count, row?.topTitle], [1, 'Other']);
});
