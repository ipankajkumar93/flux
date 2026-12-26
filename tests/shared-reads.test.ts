// U-POLL-COST (C-58): one refresh asks the router each question once, a failed read is never "no devices".
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { sharedReads } from '../src/lib/sharedReads';
import { fetchOverview } from '../src/lib/overviewLoad';
import { collectFleetSnapshot } from '../src/lib/fleet';
import { getClients } from '../src/lib/net';
import { UbusError, defaultUbusClient, type BatchReq, type BatchResult, type UbusClient } from '../src/lib/ubus';
import { EMPTY_TELEMETRY } from '../src/lib/overview';

/** A client that records what really goes to the router. */
function recorder(answer: (r: BatchReq) => unknown = (r) => `${r.object}.${r.method}`) {
  const sent: string[] = [];
  const one = (r: BatchReq) => {
    sent.push(`${r.object}.${r.method}`);
    const a = answer(r);
    if (a instanceof Error) throw a;
    return a;
  };
  const client = {
    ...defaultUbusClient,
    call: async (object: string, method: string, params?: Record<string, unknown>) =>
      one({ object, method, params: params ?? {} }),
    callBatch: async (reqs: BatchReq[]) =>
      reqs.map((r): BatchResult => {
        try {
          return { ok: true, data: one(r) };
        } catch (e) {
          return { ok: false, error: e as UbusError };
        }
      })
  } as unknown as UbusClient;
  return { client, sent };
}

test('sharedReads: the same read is sent once, across single calls and batches; writes always go out', async () => {
  const { client, sent } = recorder();
  const s = sharedReads(client);
  const [a, batch, b] = await Promise.all([
    s.call('system', 'board', {}),
    s.callBatch([
      { object: 'uci', method: 'get', params: { config: 'dhcp' } },
      { object: 'system', method: 'board' },
      { object: 'network.device', method: 'status' }
    ]),
    s.call('uci', 'get', { config: 'dhcp' })
  ]);
  assert.equal(a, 'system.board');
  assert.equal(b, 'uci.get');
  assert.deepEqual(
    batch.map((r) => r.ok && r.data),
    ['uci.get', 'system.board', 'network.device.status'],
    'answers keep the order of the questions'
  );
  assert.deepEqual([...sent].sort(), ['network.device.status', 'system.board', 'uci.get']);

  await s.call('uci', 'get', { config: 'firewall' });
  await s.call('uci', 'set', { config: 'dhcp' });
  await s.call('uci', 'set', { config: 'dhcp' });
  assert.equal(sent.filter((x) => x === 'uci.get').length, 2, 'another config is another question');
  assert.equal(sent.filter((x) => x === 'uci.set').length, 2);
  assert.equal(await sharedReads(client).call('system', 'board'), 'system.board');
  assert.equal(sent.filter((x) => x === 'system.board').length, 2, 'the next refresh asks again');
});

test('sharedReads: "no" is shared, "no answer" is asked again', async () => {
  let n = 0;
  const denied = recorder(() => new UbusError(6, 'denied'));
  const d = sharedReads(denied.client);
  await assert.rejects(d.call('system', 'info'), /denied/);
  const [again] = await d.callBatch([{ object: 'system', method: 'info' }]);
  assert.equal(again?.ok, false);
  assert.equal(denied.sent.length, 1);

  const flaky = recorder(() => (++n === 1 ? new UbusError(-1, 'timeout') : 'up'));
  const f = sharedReads(flaky.client);
  const [first, second] = await Promise.allSettled([
    f.callBatch([{ object: 'system', method: 'info' }]),
    f.call('system', 'info')
  ]);
  assert.equal(first.status === 'fulfilled' && first.value[0]?.ok, false);
  assert.equal(second.status === 'fulfilled' && second.value, 'up');
  assert.equal(flaky.sent.length, 2);
});

test('one Overview poll asks the Gateway nothing twice', async () => {
  const router = createMockRouter({
    handlers: { 'flux.clients.get': () => ({ available: true, neighbors: [], fdb: [] }) }
  });
  try {
    await fetchOverview('poll', { board: null, hw: EMPTY_TELEMETRY, radios: [], fleet: null });
    const seen = new Map<string, number>();
    for (const c of router.calls) {
      if (c.object === 'file') continue; // CPU load is two samples of the same file on purpose
      const key = `${c.object}.${c.method} ${JSON.stringify(c.params)}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    assert.deepEqual(
      [...seen].filter(([, n]) => n > 1),
      []
    );
    assert.ok(seen.has('network.device.status {}'));
  } finally {
    router.restore();
  }
});

test('an unreadable router is an error, not an empty device list', async () => {
  const router = createMockRouter();
  const deny = () => ubusError(7);
  try {
    assert.ok(Array.isArray(await getClients()));
    for (const k of [
      'luci-rpc.getHostHints',
      'luci-rpc.getDHCPLeases',
      'luci-rpc.getWirelessDevices',
      'network.device.status',
      'network.interface.dump',
      'network.wireless.status',
      'flux.clients.get',
      'uci.get'
    ])
      router.handlers[k] = deny;
    await assert.rejects(getClients(), /could not be read/);
    await assert.rejects(collectFleetSnapshot(), /could not be read/);
  } finally {
    router.restore();
  }
});
