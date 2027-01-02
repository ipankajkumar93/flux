// ubus.ts paths the main suites don't reach: odd JSON-RPC error shapes, read-only retries, ACLs
// that mean read-only, sign-in replies without a username, a reboot in progress, and browsers
// without AbortController or with storage that refuses writes. Every one must fail clearly or
// degrade, never crash or hand back the wrong data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  UbusError,
  call,
  callBatch,
  confirmAdminPassword,
  findExternalUciChanges,
  getSession,
  getVolatileAuthCreds,
  listObjects,
  login,
  logout,
  registerLogoutHook,
  restoreSession,
  rollbackPendingError,
  setSession,
  setVolatileGatewayPassword,
  registerApplyHooks,
  uciChanges,
  uciDelete,
  uciSet
} from '../src/lib/ubus';
import { rebootingState, reloginRequired, session } from '../src/lib/stores';

const SID = 'b'.repeat(32);

/** Answer every /ubus POST with `reply(body)` for the duration of `fn`. */
async function withRawReplies(reply: (body: unknown) => unknown, fn: () => Promise<void>): Promise<void> {
  const prev = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) =>
    new Response(JSON.stringify(reply(JSON.parse(String(init?.body ?? 'null')))))) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = prev;
  }
}

test('JSON-RPC errors without code or message still fail clearly (single call, batch, list)', async () => {
  setSession(SID);
  await withRawReplies(
    () => ({ jsonrpc: '2.0', id: 1, error: {} }),
    async () => {
      await assert.rejects(
        () => call('system', 'board', {}, { retries: 0 }),
        (e: unknown) => e instanceof UbusError && e.code === -1 && e.message === 'RPC error'
      );
      const both = await callBatch([
        { object: 'system', method: 'board' },
        { object: 'system', method: 'info' }
      ]);
      assert.deepEqual(
        both.map((r) => r.ok),
        [false, false]
      );
      await assert.rejects(() => listObjects('*'), /RPC error/);
    }
  );
  await withRawReplies(
    () => ({ jsonrpc: '2.0', id: 1, result: 'not-an-object' }),
    async () => assert.deepEqual(await listObjects('*'), {})
  );
  assert.deepEqual(await callBatch([]), [], 'an empty batch sends nothing');
});

test('read-only calls (luci get*, session list) are retried once after a network error', async () => {
  for (const [obj, method] of [
    ['luci', 'getTimezones'],
    ['session', 'list']
  ] as const) {
    let posts = 0;
    const prev = globalThis.fetch;
    globalThis.fetch = (async () => {
      posts++;
      if (posts === 1) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: [0, { ok: true }] }));
    }) as typeof fetch;
    try {
      assert.deepEqual(await call(obj, method, {}), { ok: true });
      assert.equal(posts, 2, `${obj}.${method} retried`);
    } finally {
      globalThis.fetch = prev;
    }
  }
});

test('requests still work in a browser without AbortController (no timeout signal)', async () => {
  const saved = globalThis.AbortController;
  Reflect.deleteProperty(globalThis, 'AbortController');
  const router = createMockRouter({ handlers: { 'system.board': () => ({ hostname: 'gw' }) } });
  try {
    setSession(SID);
    assert.deepEqual(await call('system', 'board', {}), { hostname: 'gw' });
  } finally {
    router.restore();
    globalThis.AbortController = saved;
  }
});

test('ACLs: a flux-readonly group, or any groups without write, sign in read-only', async () => {
  for (const groups of [{ 'flux-readonly': ['read'] }, { 'luci-app-x': ['read'] }]) {
    const router = createMockRouter({
      handlers: {
        'session.login': () => ({
          ubus_rpc_session: SID,
          timeout: 1800,
          expires: 1800,
          acls: { 'access-group': groups },
          data: {}
        })
      }
    });
    try {
      await login('viewer', 'pw');
      assert.deepEqual(
        get(session),
        { username: 'viewer', readOnly: true },
        'no username in the reply: the typed one is used'
      );
      assert.deepEqual(getVolatileAuthCreds(), { username: 'viewer', password: 'pw' });
      setVolatileGatewayPassword('pw2');
      assert.equal(getVolatileAuthCreds()?.password, 'pw2');
    } finally {
      router.restore();
    }
  }
});

test('restoreSession: no username in session.get means root; an unreadable session.get still restores', async () => {
  const router = createMockRouter({ handlers: { 'session.access': () => ({}), 'session.get': () => ({}) } });
  try {
    setSession(SID);
    assert.equal(await restoreSession(), 'root');
    router.handlers['session.get'] = () => ubusError(6);
    assert.equal(await restoreSession(), 'root');
  } finally {
    router.restore();
  }
});

test('confirmAdminPassword refuses an empty password without asking the router', async () => {
  const router = createMockRouter();
  try {
    assert.equal(await confirmAdminPassword(''), false);
    assert.equal(router.calls.length, 0);
  } finally {
    router.restore();
  }
});

test('a denied call during a reboot is reported as is: the session is not dropped', async () => {
  const router = createMockRouter({ handlers: { 'system.info': () => ubusError(6) } });
  try {
    setSession(SID);
    rebootingState.set({ active: true, startedAt: Date.now(), reason: 'test' });
    await assert.rejects(
      () => call('system', 'info', {}),
      (e: unknown) => e instanceof UbusError && e.code === 6
    );
    assert.equal(getSession(), SID);
    assert.equal(get(reloginRequired), false);
  } finally {
    rebootingState.set({ active: false, startedAt: 0, reason: '' });
    router.restore();
  }
});

test('a logout hook that throws does not stop sign-out; a storage that refuses writes is tolerated', async () => {
  const router = createMockRouter({ handlers: { 'session.destroy': () => ({}) } });
  const savedStorage = globalThis.sessionStorage;
  try {
    setSession(SID);
    let ran = false;
    registerLogoutHook(() => {
      throw new Error('hook failed');
    });
    registerLogoutHook(() => {
      ran = true;
    });
    await logout();
    assert.equal(ran, true, 'later hooks still run');
    Object.assign(globalThis, {
      sessionStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
        removeItem: () => {
          throw new Error('QuotaExceededError');
        }
      }
    });
    setSession(SID);
    assert.equal(getSession(), SID, 'the in-memory session works without storage');
    setSession('0'.repeat(32));
  } finally {
    Object.assign(globalThis, { sessionStorage: savedStorage });
    router.restore();
  }
});

test('rollbackPendingError without time left omits the countdown', () => {
  assert.match(
    rollbackPendingError(0).message,
    /^Another change is still waiting for you to press Keep or Revert\. Finish that first/
  );
});

test('uciChanges for one config asks for that config; external changes outside the targets are ignored', async () => {
  const ch = (p: Record<string, unknown>) => ({
    changes: p.config
      ? { [String(p.config)]: [['set', 'lan', 'ipaddr', '10.0.0.1']] }
      : { network: [['set', 'lan', 'ipaddr', '10.0.0.1']] }
  });
  const router = createMockRouter({
    handlers: {
      'uci.changes': ch,
      'flux.config.changes': ch
    }
  });
  try {
    setSession(SID);
    assert.deepEqual(Object.keys((await uciChanges('network'))?.changes ?? {}), ['network']);
    assert.equal(router.calls.at(-1)?.params.config, 'network');
    assert.deepEqual(await findExternalUciChanges(['dhcp']), {});
  } finally {
    router.restore();
  }
});

test('deleting an option that is already gone is a no-op; deleting a missing section is an error', async () => {
  const router = createMockRouter({ uci: { dhcp: { lan: { '.type': 'dhcp' } } } });
  try {
    setSession(SID);
    assert.equal(await uciDelete('dhcp', 'lan', 'dhcp_option'), undefined);
    await assert.rejects(() => uciDelete('dhcp', 'nope'));
  } finally {
    router.restore();
  }
});

test('a failed sign-in keeps the previous session; with no known user the password check uses root', async () => {
  const router = createMockRouter({ handlers: { 'session.login': () => ubusError(6) } });
  try {
    setSession(SID);
    await assert.rejects(() => login('root', 'wrong'));
    assert.equal(getSession(), SID, 'the session in use before the attempt is kept');
    session.set({ username: null, readOnly: false });
    await logout();
    assert.equal(await confirmAdminPassword('wrong'), false);
    const probe = router.calls.find((c) => c.object === 'session' && c.method === 'login');
    assert.equal(probe?.params.username, 'root');
  } finally {
    router.restore();
  }
});

test('a failed edit whose revert also fails still reports the edit error; removing apply hooks is allowed', async () => {
  const router = createMockRouter({ handlers: { 'uci.set': () => ubusError(2), 'uci.revert': () => ubusError(2) } });
  try {
    setSession(SID);
    await assert.rejects(
      () => uciSet('network', 'lan', { ipaddr: '10.0.0.1' }),
      (e: unknown) => e instanceof UbusError && e.code === 2
    );
    registerApplyHooks('test-hooks', { afterPlain: async () => {} });
    registerApplyHooks('test-hooks', null);
  } finally {
    router.restore();
  }
});

test('a denied call without any session is returned as is (nothing to expire)', async () => {
  const router = createMockRouter({ handlers: { 'system.info': () => ubusError(6) } });
  try {
    setSession('0'.repeat(32));
    await assert.rejects(
      () => call('system', 'info', {}),
      (e: unknown) => e instanceof UbusError && e.code === 6
    );
    assert.equal(get(reloginRequired), false);
  } finally {
    router.restore();
  }
});
