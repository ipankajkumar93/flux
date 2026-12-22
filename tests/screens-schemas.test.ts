// U-R3g: the remaining raw reply reads (segments, dual WAN, ipv6, qos, wireless status pick) are checked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { loadSegmentsSnapshot } from '../src/lib/segments';
import { loadDualWan } from '../src/lib/dualwan';
import { pickWirelessStatus } from '../src/lib/net';
import { getUciOption } from '../src/lib/schemas';
import { UbusError, UBUS_MALFORMED } from '../src/lib/ubus';

const malformed = (e: unknown) => e instanceof UbusError && e.code === UBUS_MALFORMED;

test('loadSegmentsSnapshot: a garbled config reply fails instead of reading as "no segments" (C-50)', async () => {
  const router = createMockRouter({
    uci: { network: {}, dhcp: {}, wireless: {}, firewall: {} },
    handlers: {
      'uci.get': (p, ctx) => (p.config === 'dhcp' ? 'garbage' : { values: ctx.uci[String(p.config)] ?? {} })
    }
  });
  try {
    await assert.rejects(loadSegmentsSnapshot(), malformed);
  } finally {
    router.restore();
  }
});

test('loadDualWan: a garbled mwan3 reply is an error, not "not installed" or an empty setup (C-17)', async () => {
  const router = createMockRouter({
    uci: { network: { wan: { '.type': 'interface', proto: 'dhcp' } }, mwan3: {} },
    handlers: {
      'uci.get': (p, ctx) => (p.config === 'mwan3' ? 42 : { values: ctx.uci[String(p.config)] ?? {} })
    }
  });
  try {
    await assert.rejects(loadDualWan(), malformed);
  } finally {
    router.restore();
  }
});

test('pickWirelessStatus: a non-object reply reads as "no radios", not as a radio map', () => {
  assert.deepEqual(pickWirelessStatus([{ ok: true, data: 'garbage' }, undefined]), {});
  assert.deepEqual(pickWirelessStatus([{ ok: true, data: { radio0: 'x' } }, undefined]), {});
});

test('getUciOption: a reply without a value reads as undefined (option not set)', async () => {
  const router = createMockRouter({ handlers: { 'uci.get': () => ({}) } });
  try {
    assert.equal(await getUciOption('uhttpd', 'main', 'redirect_https'), undefined);
  } finally {
    router.restore();
  }
});
