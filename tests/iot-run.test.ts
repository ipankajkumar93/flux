// IoT Wi-Fi page split out in U-R5p: checks before any write, rollback confirm after each change, failures shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { IotNet, IotPolicy } from '../src/lib/iot';
import {
  iotKeyDirty,
  iotLuciRows,
  iotNetDirty,
  iotPolicyDirty,
  iotRemoveLabel,
  iotWifiProblem
} from '../src/lib/iotView';
import {
  addIot5g,
  applyIotPolicy,
  applyIotWifi,
  moveIotSubnet,
  removeIot,
  setupIot,
  toggleIotMaster,
  type IotDeps
} from '../src/lib/iotRun';

const net = (over: Partial<IotNet> = {}): IotNet => ({
  ifaceId: 'iot_2g',
  ssid: 'Home-IoT',
  key: 'correcthorse12',
  encryption: 'psk2',
  disabled: false,
  isolate: true,
  device: 'radio0',
  band: '24',
  bandLabel: '2.4 GHz',
  ...over
});
const policy = { allowWan: true, allowLanToIot: true } as IotPolicy;

function fake(over: Partial<Record<keyof IotDeps, unknown>> = {}) {
  const calls: string[] = [];
  const toasts: string[] = [];
  const confirms: { label: string; opts: { onKeep?: () => void; onRevert?: () => void } }[] = [];
  const deps = {
    saveIotWifi: async () => void calls.push('wifi'),
    saveIotPolicy: async () => void calls.push('policy'),
    setAllIotEnabled: async () => void calls.push('master'),
    createIot: async (o: unknown) => void calls.push('create:' + JSON.stringify(o)),
    addOptional5gIot: async () => void calls.push('5g'),
    renumberIotSubnet: async (ip: string) => {
      calls.push('renumber');
      return ip;
    },
    removeIsolatedWifiNetwork: async (_l: string, _n: string, o: { alsoNetwork?: boolean }) => {
      calls.push('remove:' + String(o.alsoNetwork));
      return { ssidsRemoved: 2 };
    },
    startRollbackConfirm: (label: string, opts: (typeof confirms)[0]['opts']) => {
      calls.push('confirm');
      confirms.push({ label, opts });
    },
    followRename: async (b: { ssid: string }) => calls.push('follow:' + b.ssid) > 0,
    syncSharedNets: async (moved?: boolean) => void calls.push(moved ? 'sync+schedules' : 'sync'),
    toast: (m: string, k?: string) => void toasts.push(`${k}:${m}`),
    ...over
  };
  return { deps: deps as unknown as IotDeps, calls, toasts, confirms };
}
const noop = async () => {};

test('band apply: bad SSID or weak key refused before any write; good one confirms with reload', async () => {
  const f = fake();
  assert.equal(await applyIotWifi(net({ ssid: '' }), net(), noop, f.deps), false);
  assert.equal(await applyIotWifi(net({ key: 'short' }), net(), noop, f.deps), false);
  assert.deepEqual(f.calls, []);
  assert.equal(f.toasts[0], 'error:IoT Wi-Fi name must be 1–32 bytes');
  let reloads = 0;
  assert.equal(await applyIotWifi(net({ ssid: 'New' }), net(), async () => void reloads++, f.deps), true);
  assert.deepEqual(f.calls, ['wifi', 'confirm']);
  assert.equal(f.confirms[0]!.label, 'IoT Wi-Fi 2.4 GHz');
  f.confirms[0]!.opts.onKeep!();
  f.confirms[0]!.opts.onRevert!();
  assert.equal(reloads, 2);
  await new Promise((r) => setTimeout(r));
  const followed = 'follow:' + net().ssid;
  assert.deepEqual(f.calls, ['wifi', 'confirm', followed, 'sync+schedules'], 'quiet hours first: the sync takes them along');
  const ok = await applyIotWifi(net({ key: 'Staple-Battery-77' }), net(), noop, f.deps);
  assert.ok(ok, f.toasts.join());
  f.confirms[1]!.opts.onKeep!();
  await new Promise((r) => setTimeout(r));
  assert.deepEqual(f.calls.slice(4), ['wifi', 'confirm', 'sync'], 'the same name: nothing to follow');
});

test('a failed write shows the error and starts no confirm; a failed master toggle reloads', async () => {
  const boom = async () => {
    throw new Error('ubus timeout');
  };
  const f = fake({ saveIotPolicy: boom, setAllIotEnabled: boom });
  assert.equal(await applyIotPolicy(policy, noop, f.deps), false);
  let reloads = 0;
  await toggleIotMaster([net()], false, async () => void reloads++, f.deps);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.toasts, ['error:ubus timeout', 'error:ubus timeout']);
  assert.equal(reloads, 1);
});

test('setup: a bad custom address is refused; blank uses the automatic subnet', async () => {
  const f = fake();
  assert.equal(await setupIot({ subnetIp: '10.0.0', allowLanToIot: true, allowWan: false }, noop, f.deps), false);
  assert.deepEqual(f.calls, []);
  assert.equal(await setupIot({ subnetIp: ' ', allowLanToIot: true, allowWan: false }, noop, f.deps), true);
  assert.equal(f.calls[0], 'create:{"enable5g":false,"allowLanToIot":true,"allowWan":false}');
  await setupIot({ subnetIp: '10.9.0.1', allowLanToIot: false, allowWan: true }, noop, f.deps);
  assert.match(f.calls[2]!, /"subnetIp":"10.9.0.1"/);
});

test('labels use what the router reports: renumber target, removed SSID count', async () => {
  const f = fake();
  await moveIotSubnet('10.20.0.1', noop, f.deps);
  await removeIot(false, noop, f.deps);
  await removeIot(true, noop, f.deps);
  await toggleIotMaster([net()], true, noop, f.deps);
  await addIot5g(net(), 'radio1', noop, f.deps);
  assert.deepEqual(
    f.confirms.map((c) => c.label),
    [
      'Move IoT Wi-Fi to 10.20.0.1/24',
      'Removed 2 IoT Wi-Fi names',
      'Removed IoT network',
      'Enabled IoT Wi-Fi (2.4 GHz)',
      'Add optional 5 GHz IoT Wi-Fi'
    ]
  );
  assert.deepEqual(
    f.calls.filter((c) => c.startsWith('remove')),
    ['remove:false', 'remove:true']
  );
});

test('dirty helpers', () => {
  assert.equal(iotNetDirty(net(), undefined), false);
  assert.equal(iotNetDirty(net({ isolate: false }), net()), true);
  assert.equal(iotKeyDirty(net(), net()), false);
  assert.equal(iotKeyDirty(net(), net({ encryption: 'owe' })), true);
  assert.equal(iotPolicyDirty(false, { ...policy, allowWan: false }, policy), false);
  assert.equal(iotPolicyDirty(true, { ...policy, allowWan: false }, policy), true);
  assert.equal(iotWifiProblem(net(), net()), '');
  assert.equal(iotRemoveLabel(false, 1), 'Removed 1 IoT Wi-Fi name');
  assert.match(iotLuciRows('10.1.2.1')[1]!.what, /10\.1\.2\.1\/24/);
});
