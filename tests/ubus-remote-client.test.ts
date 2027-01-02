// Phase 6: the AP client (createUbusClient with a targetIp) on its failure paths. Every call goes
// through the Gateway's flux.ap relay; a scripted fake AP answers, so each failure is injected
// precisely: session expiry mid-flow, partial batch failure, a failed stage, a lost apply reply,
// an unreachable AP, HTTPS refusal, and changes staged on the AP by someone else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { getBeaconAuthState, getBeaconClient, resetAllBeaconSessions, signInBeacon } from '../src/lib/beaconSession';
import {
  HttpsRequiredError,
  UbusError,
  createUbusClient,
  defaultUbusClient,
  resetRollbackGuard
} from '../src/lib/ubus';

const IP = '192.168.1.20';
const SID = 'a'.repeat(32);

type Rpc = { jsonrpc: string; id: number; method: string; params: unknown[] };
interface FakeAp {
  /** Answer for one ubus call, or a number = ubus error status. */
  answer: (obj: string, method: string, args: Record<string, unknown>, sid: string) => unknown;
  log: string[];
  relay?: (p: Record<string, unknown>) => unknown;
}

function fakeAp(answer: FakeAp['answer']) {
  const ap: FakeAp = { answer, log: [] };
  const one = (rpc: Rpc) => {
    if (rpc.method === 'list') return { jsonrpc: '2.0', id: rpc.id, result: { 'network.interface': { status: {} } } };
    const [sid, obj, method, args] = rpc.params as [string, string, string, Record<string, unknown>];
    ap.log.push(`${obj}.${method}`);
    const r = ap.answer(obj, method, args ?? {}, sid);
    if (typeof r === 'number') return { jsonrpc: '2.0', id: rpc.id, result: [r] };
    return { jsonrpc: '2.0', id: rpc.id, result: [0, r] };
  };
  const router = createMockRouter({
    handlers: {
      'flux.ap.call': (p) => {
        if (ap.relay) return ap.relay(p);
        const body = p.body as Rpc | Rpc[];
        return { ok: true, scheme: 'https', response: Array.isArray(body) ? body.map(one) : one(body) };
      }
    }
  });
  return { ap, router };
}

const loginOk = (obj: string, method: string) =>
  obj === 'session' && method === 'login'
    ? { ubus_rpc_session: SID, acls: { 'access-group': { flux: ['read', 'write'] } } }
    : undefined;

test('without an address the client is the Gateway client', () => {
  assert.equal(createUbusClient({ targetIp: '  ' }), defaultUbusClient);
  assert.equal(createUbusClient(), defaultUbusClient);
});

test('a malformed hand-over session is not used; a valid one is', () => {
  assert.equal(createUbusClient({ targetIp: IP, initialSession: { token: 'nope' } }).getSession(), '0'.repeat(32));
  const c = createUbusClient({ targetIp: IP, initialSession: { token: SID, readOnly: true, scheme: 'http' } });
  assert.equal(c.getSession(), SID);
  assert.equal(c.isReadOnly(), true);
  assert.equal(c.getTransportScheme(), 'http');
});

test('login keeps the previous session when it fails, and logout always clears it', async () => {
  let fail = true;
  const { router } = fakeAp((o, m) =>
    o === 'session' && m === 'login' ? (fail ? 6 : loginOk(o, m)) : o === 'session' && m === 'destroy' ? 5 : {}
  );
  try {
    const c = createUbusClient({ targetIp: IP, initialSession: { token: 'b'.repeat(32) } });
    await assert.rejects(c.login('root', 'bad'), (e: unknown) => e instanceof UbusError && e.code === 6);
    assert.equal(c.getSession(), 'b'.repeat(32));
    fail = false;
    await c.login('root', 'good');
    assert.equal(c.getSession(), SID);
    assert.equal(c.isReadOnly(), false);
    await c.logout(); // the AP refuses destroy: still signed out locally
    assert.equal(c.getSession(), '0'.repeat(32));
  } finally {
    router.restore();
  }
});

test('session expiry mid-flow: a denied call is checked, the session dropped, and the caller told to sign in', async () => {
  const expired: string[] = [];
  const { ap, router } = fakeAp((o, m) => loginOk(o, m) ?? (o === 'session' && m === 'access' ? 6 : 6));
  try {
    const c = createUbusClient({ targetIp: IP, onSessionExpired: (ip) => expired.push(ip) });
    await c.login('root', 'x');
    await assert.rejects(c.call('uci', 'get', { config: 'network' }), /session expired\. Sign in again/);
    assert.deepEqual(expired, [IP]);
    assert.equal(c.getSession(), '0'.repeat(32));
    assert.ok(ap.log.includes('session.access'));
  } finally {
    router.restore();
  }
});

test('a denied call with a still-valid session is just "permission denied" (session kept)', async () => {
  const { router } = fakeAp((o, m) => loginOk(o, m) ?? (o === 'session' && m === 'access' ? { access: true } : 6));
  try {
    const c = createUbusClient({ targetIp: IP });
    await c.login('root', 'x');
    await assert.rejects(
      c.call('file', 'exec', {}),
      (e: unknown) => e instanceof UbusError && e.code === 6 && !/expired/.test(e.message)
    );
    assert.equal(c.getSession(), SID);
  } finally {
    router.restore();
  }
});

test('batch: each reply is matched to its request; a denial with a dead session expires it once', async () => {
  const expired: string[] = [];
  const { router } = fakeAp(
    (o, m) => loginOk(o, m) ?? (o === 'system' ? { hostname: 'ap' } : o === 'uci' || o === 'flux.config' || o === 'session' ? 6 : 4)
  );
  try {
    const c = createUbusClient({ targetIp: IP, onSessionExpired: (ip) => expired.push(ip) });
    assert.deepEqual(await c.callBatch([]), []);
    await c.login('root', 'x');
    const r = await c.callBatch([
      { object: 'system', method: 'board' },
      { object: 'uci', method: 'get', params: { config: 'network' } },
      { object: 'file', method: 'read' }
    ]);
    assert.deepEqual(r[0], { ok: true, data: { hostname: 'ap' } });
    assert.equal(r[1]!.ok, false);
    assert.equal(r[2]!.ok, false);
    assert.deepEqual(expired, [IP]);
  } finally {
    router.restore();
  }
});

test('batch: a missing permission does not sign the beacon out (session checked once, kept)', async () => {
  const expired: string[] = [];
  const { ap, router } = fakeAp(
    (o, m) => loginOk(o, m) ?? (o === 'session' ? { access: true } : o === 'system' ? { hostname: 'ap' } : 6)
  );
  try {
    const c = createUbusClient({ targetIp: IP, onSessionExpired: (ip) => expired.push(ip) });
    await c.login('root', 'x');
    const r = await c.callBatch([
      { object: 'system', method: 'board' },
      { object: 'usteer', method: 'remote_hosts' },
      { object: 'network.wireless', method: 'status' }
    ]);
    assert.deepEqual(
      r.map((x) => x.ok),
      [true, false, false]
    );
    assert.deepEqual(expired, []);
    assert.equal(c.getSession(), SID);
    assert.equal(ap.log.filter((l) => l === 'session.access').length, 1, 'one check per batch');
  } finally {
    router.restore();
  }
});

test('a beacon that does not answer the session check is not signed out', async () => {
  const expired: string[] = [];
  const { router } = fakeAp((o, m) => loginOk(o, m) ?? (o === 'session' ? 7 : 6)); // 7 = timeout
  try {
    const c = createUbusClient({ targetIp: IP, onSessionExpired: (ip) => expired.push(ip) });
    await c.login('root', 'x');
    await assert.rejects(c.call('uci', 'get', { config: 'network' }));
    await c.callBatch([{ object: 'uci', method: 'get', params: { config: 'network' } }]);
    assert.deepEqual(expired, []);
    assert.equal(c.getSession(), SID);
  } finally {
    router.restore();
  }
});

test('batch: a whole-request error fails every entry; a missing reply fails only its entry', async () => {
  const { ap, router } = fakeAp(() => ({}));
  try {
    const c = createUbusClient({ targetIp: IP, initialSession: { token: SID } });
    ap.relay = () => ({
      ok: true,
      response: { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }
    });
    const all = await c.callBatch([
      { object: 'a', method: 'b' },
      { object: 'c', method: 'd' }
    ]);
    assert.ok(all.every((x) => !x.ok && /Parse error/.test(String(x.ok ? '' : x.error.message))));
    ap.relay = (p) => ({
      ok: true,
      response: [{ jsonrpc: '2.0', id: (p.body as Rpc[])[0]!.id, result: [0, { a: 1 }] }]
    });
    const partial = await c.callBatch([
      { object: 'a', method: 'b' },
      { object: 'c', method: 'd' }
    ]);
    assert.deepEqual(partial[0], { ok: true, data: { a: 1 } });
    assert.match(String(!partial[1]!.ok && partial[1]!.error.message), /No reply/);
  } finally {
    router.restore();
  }
});

test('relay failures: unreachable AP, and HTTPS refused without the plain-HTTP opt-in', async () => {
  const { ap, router } = fakeAp(() => ({}));
  try {
    let allow = false;
    const c = createUbusClient({ targetIp: IP, initialSession: { token: SID }, allowHttp: () => allow });
    ap.relay = () => ({ ok: false, error: '' });
    await assert.rejects(c.call('system', 'board'), new RegExp(`Beacon ${IP.replace(/\./g, '\\.')} unreachable`));
    ap.relay = (p) => {
      assert.equal(p.allow_http, allow);
      return { ok: false, https_required: true, error: '' };
    };
    await assert.rejects(c.call('system', 'board'), (e: unknown) => e instanceof HttpsRequiredError && e.httpsRequired);
    allow = true;
    await assert.rejects(c.call('system', 'board'), HttpsRequiredError);
    ap.relay = () => ({ ok: true, scheme: 'http', response: { jsonrpc: '2.0', id: 1, result: [0, {}] } });
    await c.call('system', 'board');
    assert.equal(c.getTransportScheme(), 'http', 'the scheme the relay used is remembered');
  } finally {
    router.restore();
  }
});

test('list: objects come back; a refusal is an error, never an empty list', async () => {
  const { ap, router } = fakeAp(() => ({}));
  try {
    const c = createUbusClient({ targetIp: IP, initialSession: { token: SID } });
    assert.deepEqual(Object.keys(await c.listObjects('network.*')), ['network.interface']);
    ap.relay = () => ({
      ok: true,
      response: { jsonrpc: '2.0', id: 1, error: { code: -32002, message: 'Access denied' } }
    });
    await assert.rejects(c.listObjects(), /Access denied/);
  } finally {
    router.restore();
  }
});

test('a failed stage reverts everything this client staged on the AP; a missing option is not a failure', async () => {
  const { ap, router } = fakeAp((o, m, a) => {
    if (o === 'uci' && m === 'set' && a.section === 'bad') return 5;
    if (o === 'uci' && m === 'delete') return 4;
    return {};
  });
  try {
    const c = createUbusClient({ targetIp: IP, initialSession: { token: SID } });
    await c.uciSet('wireless', 'radio0', { channel: '6' });
    assert.equal(await c.uciDelete('network', 'lan', 'ip6assign'), undefined, 'deleting an absent option is fine');
    await assert.rejects(c.uciSet('dhcp', 'bad', { x: '1' }));
    const reverts = ap.log.filter((x) => x === 'uci.revert').length;
    assert.equal(reverts, 3, 'wireless, network and dhcp were reverted');
    await assert.rejects(c.uciDelete('network', 'lan'), 'deleting a whole missing section is an error');
  } finally {
    router.restore();
  }
});

test('uciRevert of one config only forgets that config; revert of all reverts each staged one', async () => {
  const { ap, router } = fakeAp(() => ({}));
  try {
    const c = createUbusClient({ targetIp: IP, initialSession: { token: SID } });
    await c.uciSet('wireless', 'a', { x: '1' });
    await c.uciRename('network', 'a', 'b');
    await c.uciOrder('firewall', ['a', 'b']);
    await c.uciAdd('dhcp', 'host', undefined, { name: 'x' });
    await c.uciRevert('wireless');
    ap.log.length = 0;
    await c.uciRevert();
    assert.equal(ap.log.filter((x) => x === 'uci.revert').length, 3);
  } finally {
    router.restore();
  }
});

test('apply with rollback: a lost reply after an address change still counts as applied', async () => {
  resetRollbackGuard(false);
  const { ap, router } = fakeAp(() => ({}));
  try {
    const c = createUbusClient({ targetIp: IP, initialSession: { token: SID } });
    await c.uciSet('network', 'lan', { ipaddr: '192.168.2.1' });
    ap.relay = (p) => {
      const b = p.body as Rpc;
      if ((b.params as unknown[])[2] === 'apply') return { ok: false, error: 'timeout' };
      return { ok: true, response: { jsonrpc: '2.0', id: b.id, result: [0, {}] } };
    };
    await c.uciApplyRollback(30, true);
    assert.deepEqual(c.lastAppliedConfigs!(), ['network']);
  } finally {
    router.restore();
    resetRollbackGuard(true);
  }
});

test('apply failure without an address change reverts the staged changes', async () => {
  resetRollbackGuard(false);
  const { ap, router } = fakeAp((o, m) => (o === 'uci' && m === 'apply' ? 5 : {}));
  try {
    const c = createUbusClient({ targetIp: IP, initialSession: { token: SID } });
    await c.uciSet('wireless', 'radio0', { channel: '6' });
    await assert.rejects(c.uciApplyRollback(30, false));
    assert.ok(ap.log.includes('uci.revert'));
    assert.deepEqual(c.lastAppliedConfigs!(), []);
  } finally {
    router.restore();
    resetRollbackGuard(true);
  }
});

test('changes staged on the AP by someone else are reported; an unreadable list is "unknown", not "none"', async () => {
  let fail = false;
  const { router } = fakeAp((o, m) =>
    o === 'uci' && m === 'changes'
      ? fail
        ? 6
        : { changes: { network: [['set', 'lan', 'ipaddr', '10.0.0.1']], wireless: [['set', 'x']], dhcp: [] } }
      : {}
  );
  try {
    const c = createUbusClient({ targetIp: IP, initialSession: { token: SID } });
    await c.uciSet('wireless', 'x', { a: '1' }); // ours
    assert.deepEqual(Object.keys(await c.findExternalUciChanges()), ['network']);
    assert.deepEqual(Object.keys(await c.findExternalUciChanges(['wireless'])), []);
    fail = true;
    await assert.rejects(
      c.findExternalUciChanges(),
      (e: unknown) => (e as Error).name === 'ExternalChangesUnknownError'
    );
  } finally {
    router.restore();
  }
});

test('read helpers pass only the arguments given; commit, confirm and rollback reach the AP', async () => {
  const seen: Array<[string, Record<string, unknown>]> = [];
  const { router } = fakeAp((o, m, a) => {
    seen.push([`${o}.${m}`, a]);
    return o === 'uci' && m === 'changes' ? { changes: {} } : {};
  });
  try {
    const c = createUbusClient({ targetIp: IP, initialSession: { token: SID } });
    await c.uciGet('network');
    await c.uciGet('network', 'lan', 'ipaddr');
    await c.uciChanges();
    await c.uciChanges('wireless');
    await c.uciSet('system', '@system[0]', { hostname: 'ap' });
    await c.uciCommit('system');
    assert.deepEqual(c.lastAppliedConfigs!(), ['system']);
    await c.uciConfirm();
    await c.uciRollback();
    assert.deepEqual(
      seen.map(([k, a]) => `${k} ${JSON.stringify(a)}`),
      [
        'flux.config.get {"config":"network"}',
        'flux.config.get {"config":"network","section":"lan","option":"ipaddr"}',
        'uci.changes {}',
        'flux.config.changes {}',
        'uci.changes {"config":"wireless"}',
        'uci.set {"config":"system","section":"@system[0]","values":{"hostname":"ap"}}',
        'uci.commit {"config":"system"}',
        'uci.confirm {}',
        'uci.rollback {}'
      ]
    );
  } finally {
    router.restore();
  }
});

test('an AP session that expires mid-flow marks that AP as signed out, with a reason', async () => {
  resetAllBeaconSessions();
  let expired = false;
  const { router } = fakeAp((o, m) => loginOk(o, m) ?? (expired ? 6 : { hostname: 'ap' }));
  try {
    const st = await signInBeacon(IP, 'root', 'pw');
    assert.equal(st.authenticated, true);
    await getBeaconClient(IP).call('system', 'board');
    expired = true;
    await assert.rejects(getBeaconClient(IP).call('system', 'board'), /session expired/);
    const after = getBeaconAuthState(IP);
    assert.equal(after.authenticated, false);
    assert.equal(after.lastError, 'Session expired. Sign in again.');
  } finally {
    router.restore();
    resetAllBeaconSessions();
  }
});
