// Regression tests for bugs found in the Flux audit. Each test fails on the pre-fix code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter } from './helpers/mockRouter';
import { call, callBatch, setSession, UbusError } from '../src/lib/ubus';
import { routerReachable } from '../src/lib/stores';
import { isIpv4, isCidr4, isNetmask } from '../src/lib/validate';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** Intercept /ubus with a hand-written reply so we can simulate router misbehaviour. */
function withUbusReply(reply: (payload: any) => Response) {
  const router = createMockRouter({
    fetchRoutes: [
      {
        match: (url) => url.endsWith('/ubus'),
        respond: (_url, init) => reply(JSON.parse(String(init?.body ?? 'null')))
      }
    ]
  });
  return router;
}

test('callBatch: a whole-batch error object fails every call instead of reporting ok with no data', async () => {
  const router = withUbusReply(() => json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
  try {
    const res = await callBatch([
      { object: 'system', method: 'board' },
      { object: 'system', method: 'info' },
      { object: 'network.interface', method: 'dump' }
    ]);
    assert.equal(res.length, 3);
    for (const r of res) {
      assert.equal(r.ok, false, 'every entry must be a failure');
      if (!r.ok) assert.match(r.error.message, /Parse error/);
    }
  } finally {
    router.restore();
  }
});

test('callBatch: a missing reply is an error, never another call\'s data', async () => {
  const router = withUbusReply((payload) => {
    // Answer only the first and third request; drop the second.
    const [a, , c] = payload as Array<{ id: number }>;
    return json([
      { jsonrpc: '2.0', id: a.id, result: [0, { who: 'first' }] },
      { jsonrpc: '2.0', id: c.id, result: [0, { who: 'third' }] }
    ]);
  });
  try {
    const res = await callBatch([
      { object: 'system', method: 'board' },
      { object: 'system', method: 'info' },
      { object: 'network.interface', method: 'dump' }
    ]);
    assert.equal(res.length, 3);
    assert.deepEqual(res[0].ok && res[0].data, { who: 'first' });
    assert.equal(res[1].ok, false, 'dropped reply must not succeed');
    assert.deepEqual(res[2].ok && res[2].data, { who: 'third' }, 'third must not receive the second slot\'s reply');
  } finally {
    router.restore();
  }
});

test('callBatch: replies with a different id are not matched by position', async () => {
  const router = withUbusReply((payload) => {
    const [a] = payload as Array<{ id: number }>;
    return json([{ jsonrpc: '2.0', id: a.id + 9999, result: [0, { who: 'stranger' }] }]);
  });
  try {
    const res = await callBatch([{ object: 'system', method: 'board' }]);
    assert.equal(res[0].ok, false);
  } finally {
    router.restore();
  }
});

test('callBatch: still correlates out-of-order replies by id', async () => {
  const router = withUbusReply((payload) => {
    const reqs = payload as Array<{ id: number; params: [string, string, string] }>;
    return json(
      [...reqs].reverse().map((r) => ({ jsonrpc: '2.0', id: r.id, result: [0, { echo: r.params[2] }] }))
    );
  });
  try {
    const res = await callBatch([
      { object: 'system', method: 'board' },
      { object: 'system', method: 'info' }
    ]);
    assert.deepEqual(res[0].ok && res[0].data, { echo: 'board' });
    assert.deepEqual(res[1].ok && res[1].data, { echo: 'info' });
  } finally {
    router.restore();
  }
});

test('a non-JSON 200 from /ubus is reported as a bad response, not as an unreachable router', async () => {
  const router = createMockRouter({
    fetchRoutes: [
      {
        match: (url) => url.endsWith('/ubus'),
        respond: () => new Response('<html><body>Captive portal</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
      }
    ]
  });
  try {
    routerReachable.set(true);
    await assert.rejects(
      () => call('system', 'board'),
      (e: any) => e instanceof UbusError && /non-JSON/.test(e.message)
    );
    assert.equal(get(routerReachable), true, 'router answered, so it is reachable');
  } finally {
    routerReachable.set(true);
    router.restore();
    setSession('00000000000000000000000000000000');
  }
});

test('IPv4/CIDR validators reject leading zeros and keep accepting normal addresses', () => {
  for (const bad of ['192.168.01.1', '10.0.08.1', '010.0.0.1', '1.1.1.00', '00.0.0.0', '192.168.1.001']) {
    assert.equal(isIpv4(bad), false, `${bad} must be rejected`);
  }
  assert.equal(isCidr4('10.0.0.01/24'), false);
  assert.equal(isCidr4('10.0.0.1/024'), false);
  for (const good of ['0.0.0.0', '192.168.1.1', '10.0.0.1', '255.255.255.255', '172.16.254.9', '100.64.0.10', '8.8.8.8']) {
    assert.equal(isIpv4(good), true, `${good} must be accepted`);
  }
  assert.equal(isCidr4('192.168.1.0/24'), true);
  assert.equal(isCidr4('0.0.0.0/0'), true);
  assert.equal(isNetmask('255.255.255.0'), true);
  assert.equal(isNetmask('255.255.255.00'), false);
  assert.equal(isIpv4('256.1.1.1'), false);
  assert.equal(isIpv4('1.2.3'), false);
  assert.equal(isIpv4('1.2.3.4.5'), false);
});
