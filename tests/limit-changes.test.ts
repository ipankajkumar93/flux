// U-SPLIT: the changes a device's limits can get, shared by Parental Controls and the Device Inspector.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter } from './helpers/mockRouter';
import {
  bandwidthStep,
  pauseStep,
  removeBandwidthStep,
  removeParentalStep,
  resumeStep,
  runLimitStep,
  scheduleStep,
  toggleBlockStep,
  type LimitChange,
  type LimitStep
} from '../src/lib/limitChanges';
import { limitsAt, loadRouterControls, type DeviceLimits } from '../src/lib/fleetControls';
import { defaultUbusClient } from '../src/lib/ubus';
import { toasts } from '../src/lib/toast';

const dev = { mac: 'aa:bb:cc:00:00:01', name: 'Tablet', reservedIp: '192.168.1.40' };
const SELF = '192.168.1.1';
const none: DeviceLimits = { blocked: false, blockId: null, parental: undefined, bw: undefined };
const draft = { enabled: true, days: ['Mon'], from: '21:00', to: '07:00' };
const bw = { enabled: true, down: '10', up: '2' };
const uci = () => ({
  firewall: {
    defaults: { '.type': 'defaults' },
    lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
    wan: { '.type': 'zone', name: 'wan', network: ['wan'] }
  },
  flux: {},
  dhcp: {}
});
const last = () => get(toasts).at(-1);

async function withRouter(
  fn: (run: (s: LimitStep) => Promise<boolean>, limits: () => Promise<DeviceLimits>, log: string[]) => Promise<void>,
  opts: Parameters<typeof createMockRouter>[0] = {}
) {
  const router = createMockRouter({ uci: uci(), ...opts });
  const log: string[] = [];
  const hooks = { start: () => void log.push('start'), done: async () => void log.push('done') };
  try {
    await fn(
      (s) => runLimitStep(s, { target: { kind: 'self' }, selfIp: SELF, mac: dev.mac }, hooks),
      async () => limitsAt({ [SELF]: await loadRouterControls(SELF, defaultUbusClient) }, SELF, dev.mac),
      log
    );
  } finally {
    router.restore();
  }
}

test('pause, schedule, block and bandwidth are written, re-read, and taken back', async () => {
  await withRouter(async (run, limits, log) => {
    assert.equal(await run(pauseStep(dev, none, false)), true);
    assert.deepEqual(log, ['start', 'done']);
    assert.equal(last()?.msg, 'Paused Tablet');
    assert.equal((await limits()).parental?.paused, true);
    assert.equal(await run(resumeStep(dev, await limits())), true);
    assert.equal(Boolean((await limits()).parental?.paused), false);

    assert.equal(await run(scheduleStep(dev, await limits(), draft, false)), true);
    assert.equal((await limits()).parental?.scheduled, true);
    assert.equal(await run(scheduleStep(dev, await limits(), { ...draft, enabled: false }, false)), true);
    assert.equal(Boolean((await limits()).parental?.scheduled), false);

    assert.equal(await run(toggleBlockStep(dev, await limits(), false)), true);
    assert.equal((await limits()).blocked, true);
    assert.equal(await run(toggleBlockStep(dev, await limits(), false)), true);
    assert.equal((await limits()).blocked, false);

    assert.equal(await run(bandwidthStep(dev, bw, false)), true);
    assert.equal((await limits()).bw?.downMbps, 10);
    assert.equal(await run(removeBandwidthStep(dev, await limits())), true);
    assert.equal((await limits()).bw, undefined);

    assert.equal(await run(scheduleStep(dev, await limits(), draft, false)), true);
    assert.equal(await run(removeParentalStep(await limits())), true);
    assert.equal((await limits()).parental?.ids.length ?? 0, 0);
  });
});

test('nothing to do, not possible here and not valid never reach the router', async () => {
  await withRouter(async (run, _limits, log) => {
    const cases: [LimitStep, boolean][] = [
      [resumeStep(dev, none), true],
      [removeBandwidthStep(dev, none), true],
      [removeParentalStep(none), true],
      [scheduleStep(dev, none, { ...draft, enabled: false }, false), true],
      // A Monitored AP with DHCP off only bridges its clients: a new limit there would do nothing.
      [pauseStep(dev, none, true), false],
      [toggleBlockStep(dev, none, true), false],
      [scheduleStep(dev, none, draft, true), false],
      [bandwidthStep(dev, bw, true), false],
      [scheduleStep(dev, none, { ...draft, days: [] }, false), false],
      [bandwidthStep({ ...dev, reservedIp: null }, bw, false), false]
    ];
    for (const [i, [step, saved]] of cases.entries()) assert.equal(await run(step), saved, `case ${i}`);
    assert.deepEqual(log, []);
    assert.match(last()?.msg ?? '', /static IP reservation/);
  });
  // Taking a limit off stays possible there.
  assert.equal(typeof toggleBlockStep(dev, { ...none, blocked: true, blockId: 'b' }, true), 'object');
  assert.equal(scheduleStep(dev, none, { ...draft, enabled: false }, true), 'none');
});

test('a change the router did not keep is an error, and the page still re-reads', async () => {
  await withRouter(async (run, _limits, log) => {
    const lost: LimitChange = { run: async () => {}, applied: (l) => l.blocked, ok: 'yes', fail: 'Could not block' };
    assert.equal(await run(lost), false);
    assert.deepEqual(log, ['start', 'done']);
    assert.match(last()?.msg ?? '', /^Could not block: the router did not keep/);
  });
});
