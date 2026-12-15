import test from 'node:test';
import assert from 'node:assert/strict';
import * as v from 'valibot';
import {
  callChecked,
  parseReply,
  getUciConfig,
  uciStr,
  uciList,
  ExecReply,
  InterfaceDump,
  UciConfigReply,
  SystemInfo,
  DeviceStatusMap
} from '../src/lib/schemas';
import { UbusError, UBUS_MALFORMED } from '../src/lib/ubus';
import { createMockRouter } from './helpers/mockRouter';

test('lenient: unknown fields are kept, missing fields get defaults', () => {
  const r = parseReply(ExecReply, { code: 0, extra: 1 }, 'file.exec');
  assert.equal(r.stdout, '');
  assert.equal((r as Record<string, unknown>).extra, 1);
  assert.deepEqual(parseReply(InterfaceDump, {}, 'dump').interface, []);
  assert.deepEqual(parseReply(UciConfigReply, undefined, 'uci.get').values, {});
});

test('lenient: a wrong-typed field falls back instead of failing the read', () => {
  const s = parseReply(SystemInfo, { uptime: '12', memory: 'x', load: [1, 'a', 2] }, 'system.info');
  assert.equal(s.uptime, undefined, 'string uptime -> undefined, like the old num() did');
  assert.deepEqual(s.memory, {});
  assert.deepEqual(s.load, [1, 2], 'bad list items dropped');
  const d = parseReply(InterfaceDump, { interface: [{ interface: 'wan', up: 'yes', route: 'none' }, 'junk'] }, 'dump');
  assert.equal(d.interface.length, 1);
  assert.equal(d.interface[0]?.up, undefined);
  assert.deepEqual(d.interface[0]?.route, []);
});

test('only a wrong overall shape is a UbusError MALFORMED with a readable message', () => {
  for (const [schema, raw] of [
    [InterfaceDump, 'nope'],
    [ExecReply, 42],
    [DeviceStatusMap, ['eth0']]
  ] as const) {
    assert.throws(
      () => parseReply(schema, raw, 'x.y'),
      (e: unknown) => e instanceof UbusError && e.code === UBUS_MALFORMED && /x\.y/.test(e.message)
    );
  }
});

test('uciStr / uciList read options of either form', () => {
  const s = { '.type': 'interface', ipaddr: ['192.168.1.1/24'], dns: '1.1.1.1 9.9.9.9', n: 3 };
  assert.equal(uciStr(s, 'ipaddr'), '192.168.1.1/24');
  assert.equal(uciStr(s, 'n'), '3');
  assert.equal(uciStr(s, 'missing'), '');
  assert.deepEqual(uciList(s, 'dns'), ['1.1.1.1', '9.9.9.9']);
  assert.deepEqual(uciList(s, 'ipaddr'), ['192.168.1.1/24']);
});

test('callChecked and getUciConfig read through the client and check the reply', async () => {
  const router = createMockRouter({
    uci: { network: { lan: { '.type': 'interface', proto: 'static' } } },
    handlers: { 'system.board': () => ({ model: 'Test', release: { version: '25.12.6' } }) }
  });
  try {
    const board = await callChecked(v.looseObject({ model: v.optional(v.string(), '') }), 'system', 'board');
    assert.equal(board.model, 'Test');
    const net = await getUciConfig('network');
    assert.equal(net.lan?.['.type'], 'interface');
    assert.equal(net.lan?.proto, 'static');
  } finally {
    router.restore();
  }
});
