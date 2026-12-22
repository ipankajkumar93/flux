// The AP client (relayed through the Gateway's flux.ap) on reply shapes the main suite doesn't
// send: an empty batch, a batch-wide error without code, list replies without a usable result,
// deleting an option the AP no longer has, and an AP whose `uci changes` reply has no changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { UbusError, createUbusClient, setSession } from '../src/lib/ubus';
import { getBeaconAuthState, resetAllBeaconSessions, signInBeacon } from '../src/lib/beaconSession';

const IP = '192.168.1.30';
const SID = 'e'.repeat(32);

/** An AP behind the relay whose JSON-RPC reply is `reply(body)`. */
function relayed(reply: (body: unknown) => unknown) {
  const router = createMockRouter({
    handlers: { 'flux.ap.call': (p) => ({ ok: true, scheme: 'https', response: reply(p.body) }) }
  });
  setSession('f'.repeat(32));
  const client = createUbusClient({ targetIp: IP, initialSession: { token: SID, readOnly: false, scheme: 'https' } });
  return { router, client };
}

test('AP batch: nothing to send, or one error for the whole batch with no code or message', async () => {
  const { router, client } = relayed(() => ({ jsonrpc: '2.0', id: null, error: {} }));
  try {
    assert.deepEqual(await client.callBatch([]), []);
    const r = await client.callBatch([
      { object: 'system', method: 'board' },
      { object: 'system', method: 'info' }
    ]);
    assert.deepEqual(
      r.map((x) => (x.ok ? 'ok' : `${x.error.code} ${x.error.message}`)),
      ['-1 RPC error', '-1 RPC error']
    );
    await assert.rejects(
      () => client.listObjects('*'),
      (e: unknown) => e instanceof UbusError && e.message === 'RPC error'
    );
  } finally {
    router.restore();
  }
});

test('AP list without an object result reads as no objects', async () => {
  const { router, client } = relayed(() => ({ jsonrpc: '2.0', id: 1, result: null }));
  try {
    assert.deepEqual(await client.listObjects('*'), {});
  } finally {
    router.restore();
  }
});

test('AP: deleting an option that is already gone is a no-op; no changes reply means nothing external', async () => {
  const one = (rpc: { id: number; params: unknown[] }) => {
    const [, obj, method] = rpc.params as [string, string, string];
    if (obj === 'uci' && method === 'delete')
      return {
        jsonrpc: '2.0',
        id: rpc.id,
        result: [rpc.params[3] && (rpc.params[3] as { option?: string }).option === 'gone' ? 5 : 4]
      };
    if (obj === 'uci' && method === 'changes') return { jsonrpc: '2.0', id: rpc.id, result: [0, {}] };
    return { jsonrpc: '2.0', id: rpc.id, result: [0, {}] };
  };
  const { router, client } = relayed((body) =>
    Array.isArray(body) ? body.map(one) : one(body as { id: number; params: unknown[] })
  );
  try {
    assert.equal(await client.uciDelete('dhcp', 'lan', 'dhcp_option'), undefined);
    assert.equal(await client.uciDelete('dhcp', 'lan', 'gone'), undefined, 'NO_DATA counts as already gone too');
    assert.deepEqual(await client.findExternalUciChanges(['dhcp']), {});
  } finally {
    router.restore();
  }
});

test('AP sign-in: an empty relay answer (NO_DATA) and other errors get their own messages, not "wrong password"', async () => {
  for (const [status, expected] of [
    [5, 'Beacon proxy returned no data (verify flux-mesh / flux.ap on Gateway).'],
    [2, 'INVALID_ARGUMENT']
  ] as const) {
    const { router } = relayed((body) => ({ jsonrpc: '2.0', id: (body as { id: number }).id, result: [status] }));
    try {
      resetAllBeaconSessions();
      await assert.rejects(() => signInBeacon('192.168.1.31', 'root', 'pw'));
      const st = getBeaconAuthState('192.168.1.31');
      assert.equal(st.authenticated, false);
      assert.ok(st.lastError.includes(expected), st.lastError);
      assert.doesNotMatch(st.lastError, /Invalid username or password/);
    } finally {
      router.restore();
    }
  }
});
