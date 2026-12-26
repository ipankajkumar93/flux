import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { createUbusClient, getSession, getVolatileAuthCreds, login, setSession } from '../src/lib/ubus';
import { setPassword } from '../src/lib/system';

const SID = 'a'.repeat(32);

/** A router whose root password is `pw.now`; `changes: false` is a passwd that reports success but keeps the old one. */
function passwordRouter(opts: { result?: unknown; changes?: boolean } = {}) {
  const pw = { now: 'Old-Pass-1234' };
  const router = createMockRouter({
    handlers: {
      'luci.setPassword': (p: Record<string, unknown>) => {
        if (opts.changes !== false) pw.now = String(p.password);
        return { result: 'result' in opts ? opts.result : true };
      },
      'session.login': (p: Record<string, unknown>) =>
        p.password === pw.now
          ? { ubus_rpc_session: SID, timeout: 1800, expires: 1800, acls: {}, data: { username: String(p.username) } }
          : ubusError(6)
    }
  });
  return { router, pw };
}

test('setPassword: success only after a test sign-in; the session stays, the remembered password follows (S-35)', async () => {
  const { router } = passwordRouter();
  try {
    await login('root', 'Old-Pass-1234');
    const before = getSession();
    await setPassword('New-Pass-5678');
    assert.equal(getSession(), before);
    assert.equal(getVolatileAuthCreds()?.password, 'New-Pass-5678');
    const probe = router.calls.filter((c) => c.object === 'session' && c.method === 'login').at(-1);
    assert.deepEqual(probe?.params, { username: 'root', password: 'New-Pass-5678', timeout: 10 });
  } finally {
    router.restore();
  }
});

test('setPassword: a refused change is an error and the old password stays remembered', async () => {
  for (const result of [false, undefined]) {
    const { router } = passwordRouter({ result, changes: false });
    try {
      await login('root', 'Old-Pass-1234');
      await assert.rejects(setPassword('New-Pass-5678'), /old password still works/);
      assert.equal(getVolatileAuthCreds()?.password, 'Old-Pass-1234');
    } finally {
      router.restore();
    }
  }
});

test('setPassword: "changed" but the new password cannot sign in is an error', async () => {
  const { router } = passwordRouter({ changes: false });
  try {
    await login('root', 'Old-Pass-1234');
    await assert.rejects(setPassword('New-Pass-5678'), /refused a test sign-in/);
    assert.equal(getVolatileAuthCreds()?.password, 'Old-Pass-1234');
  } finally {
    router.restore();
  }
});

test('setPassword: a check that cannot run says so instead of claiming either result', async () => {
  const { router } = passwordRouter();
  try {
    await login('root', 'Old-Pass-1234');
    router.handlers['session.login'] = () => ubusError(7);
    await assert.rejects(setPassword('New-Pass-5678'), /could not check it/);
  } finally {
    router.restore();
  }
});

test('setPassword: another signed-in user keeps their own remembered password', async () => {
  const { router } = passwordRouter();
  try {
    await login('helper', 'Old-Pass-1234');
    await setPassword('New-Pass-5678');
    assert.deepEqual(getVolatileAuthCreds(), { username: 'helper', password: 'Old-Pass-1234' });
  } finally {
    router.restore();
  }
});

test('setPassword on a beacon: the test sign-in goes to the beacon and its session is kept', async () => {
  const bodies: { params: [string, string, string, Record<string, unknown>] }[] = [];
  let loginCode = 0;
  const router = createMockRouter({
    handlers: {
      'flux.ap.call': (p: Record<string, unknown>) => {
        const body = p.body as (typeof bodies)[number];
        bodies.push(body);
        const isLogin = body.params[1] === 'session' && body.params[2] === 'login';
        const result = isLogin ? (loginCode ? [loginCode] : [0, { ubus_rpc_session: SID }]) : [0, { result: true }];
        return { ok: true, scheme: 'https', response: { jsonrpc: '2.0', id: 1, result } };
      }
    }
  });
  setSession(SID);
  try {
    const token = 'b'.repeat(32);
    const beacon = createUbusClient({ targetIp: '192.168.1.2', initialSession: { token } });
    await setPassword('New-Pass-5678', beacon);
    assert.equal(bodies.at(-1)?.params[0], '0'.repeat(32));
    assert.equal(beacon.getSession(), token);
    loginCode = 6;
    await assert.rejects(setPassword('New-Pass-5678', beacon), /refused a test sign-in/);
    assert.equal(beacon.getSession(), token);
  } finally {
    router.restore();
  }
});
