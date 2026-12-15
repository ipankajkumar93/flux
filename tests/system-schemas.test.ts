// U-R3d: system-group libraries read schema-checked replies.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as v from 'valibot';
import { createMockRouter } from './helpers/mockRouter';
import { DeviceStatusMap } from '../src/lib/schemas';
import { buildTopologyScope } from '../src/lib/clients';
import { editCrontab, serviceBootState } from '../src/lib/services';
import { readRouterTimeState } from '../src/lib/timeSync';
import { getFreeStorageKb } from '../src/lib/software';

test('device status: a plain port is not a bridge (missing bridge-members stays missing)', () => {
  const devStatus = v.parse(DeviceStatusMap, {
    'br-lan': { type: 'bridge', 'bridge-members': ['lan1'] },
    lan1: { devtype: 'dsa', carrier: true },
    'br-guest': { 'bridge-members': [] }
  });
  assert.equal(devStatus.lan1?.['bridge-members'], undefined);
  const scope = buildTopologyScope({ devStatus });
  assert.deepEqual([...scope.bridgeDevs].sort(), ['br-guest', 'br-lan']);
});

test('editCrontab: a garbled read of the crontab aborts; the file is not overwritten', async () => {
  const router = createMockRouter({ handlers: { 'file.read': () => 'garbage' } });
  try {
    await assert.rejects(editCrontab((cur) => `${cur}0 4 * * * /sbin/reboot # flux\n`));
    assert.equal(
      router.calls.some((c) => c.object === 'file' && c.method === 'write'),
      false
    );
  } finally {
    router.restore();
  }
});

test('readRouterTimeState: a non-numeric unixtime falls through to the next clock source', async () => {
  const now = Math.floor(Date.now() / 1000);
  const replies: Record<string, unknown> = {
    'luci.getUnixtime': { unixtime: 'soon' },
    'luci.getLocaltime': {},
    'system.info': { localtime: now },
    'system.board': { release: { builddate: String(now - 86_400) } },
    'uci.get': { values: { s: { '.type': 'system', zonename: 'Europe/Berlin', timezone: 'CET-1CEST' } } }
  };
  const callFn = async <T>(obj: string, method: string): Promise<T> => replies[`${obj}.${method}`] as T;
  const st = await readRouterTimeState(callFn);
  assert.equal(st.routerEpochSec, now);
  assert.equal(st.buildDateSec, now - 86_400);
  assert.equal(st.needsSync, false);
  assert.equal(st.zonename, 'Europe/Berlin');
});

test('serviceBootState reads rc list; a non-boolean enabled flag is "unknown"', async () => {
  let reply: unknown = { firewall: { enabled: true, running: false } };
  const router = createMockRouter({ handlers: { 'rc.list': () => reply } });
  try {
    assert.equal(await serviceBootState('firewall'), 'enabled');
    reply = { firewall: { enabled: 'yes' } };
    assert.equal(await serviceBootState('firewall'), 'unknown');
    reply = 'garbage';
    assert.equal(await serviceBootState('firewall'), 'unknown');
  } finally {
    router.restore();
  }
});

test('getFreeStorageKb prefers root.avail, then storage.free (bytes)', async () => {
  let reply: unknown = { root: { avail: 2048, free: 4096 } };
  const router = createMockRouter({ handlers: { 'system.info': () => reply } });
  try {
    assert.equal(await getFreeStorageKb(), 2048);
    reply = { root: 'none', storage: { free: 1_048_576 } };
    assert.equal(await getFreeStorageKb(), 1024);
  } finally {
    router.restore();
  }
});
