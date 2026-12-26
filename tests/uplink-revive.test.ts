// HIL HW-22: a Wi-Fi uplink (wwan on a STA) that netifd leaves `available:false` (NO_DEVICE) after an
// apply or a rollback is brought back with `down` + `up` once, then the health check / rollback decides.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { defaultUbusClient, uciSet } from '../src/lib/ubus';
import { applyWithVerifiedConfirm } from '../src/lib/confirm';
import {
  createUplinkReviver,
  reviveAfterRollback,
  staNetworks,
  stuckWifiUplinks
} from '../src/lib/uplinkRevive';
import type { InterfaceStatus, WirelessRadio } from '../src/lib/schemas';
import { fixture, type Fixture } from './helpers/fixture';

const radios = (staIfname = 'phy1-sta0'): Record<string, WirelessRadio> => fixture({
  radio1: {
    up: true,
    interfaces: [
      { section: 'default_radio1', ifname: 'phy1-ap0', config: { mode: 'ap', ssid: 'Home', network: ['lan'] } },
      { section: 'wifinet2', ifname: staIfname, config: { mode: 'sta', ssid: 'Upstream', network: ['wwan'] } }
    ]
  }
});
type Tail<T extends unknown[]> = T extends [unknown, ...infer R] ? R : never;
const STUCK = { interface: 'wwan', up: false, available: false, autostart: true };

const stuck = (ifaces: Fixture<InterfaceStatus>[], ...rest: Tail<Parameters<typeof stuckWifiUplinks>>) =>
  stuckWifiUplinks(fixture(ifaces), ...rest);

test('stuckWifiUplinks: only an autostart STA uplink with NO_DEVICE (available:false) and not up', () => {
  assert.deepEqual([...staNetworks(radios())], ['wwan']);
  assert.deepEqual(stuck([STUCK, { interface: 'lan', up: true, available: true }], radios()), ['wwan']);
  assert.deepEqual(stuck([{ ...STUCK, available: true }], radios()), [], 'waiting for DHCP, not stuck');
  assert.deepEqual(stuck([{ ...STUCK, up: true }], radios()), []);
  assert.deepEqual(stuck([{ ...STUCK, autostart: false }], radios()), [], 'switched off on purpose');
  assert.deepEqual(stuck([{ ...STUCK, interface: 'wan' }], radios()), [], 'wired WAN is never touched');
  assert.deepEqual(stuck([STUCK], radios('')), [], 'STA not running');
  assert.deepEqual(stuck([STUCK], radios(), ['lan']), [], 'outside the probed list');
  assert.deepEqual(stuck([{ ...STUCK, available: undefined }], radios()), [], 'unknown is not stuck');
});

/** Mock router: wwan rides on a STA; it goes stuck when `stuck()` and only down+up clears it. */
function uplinkRouter(opts: { stuckAfterApply?: boolean; stuckAfterRollback?: boolean; sta?: boolean } = {}) {
  let stuck = false;
  let downSeen = false;
  const router = createMockRouter({
    uci: { network: { lan: { '.type': 'interface', proto: 'static' }, wwan: { '.type': 'interface', proto: 'dhcp' } } },
    handlers: {
      'network.wireless.status': () => (opts.sta === false ? {} : radios()),
      'network.interface.dump': () => ({
        interface: [
          { interface: 'loopback', up: true, available: true, autostart: true },
          { interface: 'lan', up: true, available: true, autostart: true },
          { interface: 'wwan', up: !stuck, available: !stuck, autostart: true }
        ]
      }),
      'network.interface.wwan.down': () => {
        downSeen = true;
        return {};
      },
      'network.interface.wwan.up': () => {
        if (downSeen) stuck = false; // VERIFIED on 25.12.7: plain `up` does not clear NO_DEVICE
        return {};
      },
      'uci.apply': () => {
        if (opts.stuckAfterApply) stuck = true;
        return {};
      },
      'uci.rollback': () => {
        if (opts.stuckAfterRollback) stuck = true;
        return {};
      }
    }
  });
  const ifCalls = () =>
    router.calls.filter((c) => c.object === 'network.interface.wwan').map((c) => c.method);
  return { router, ifCalls, isStuck: () => stuck };
}

test('reviver: waits until the uplink was stuck for stuckMs, then down+up once', async () => {
  const { router, ifCalls } = uplinkRouter({ stuckAfterApply: true });
  try {
    await defaultUbusClient.call('uci', 'apply', {});
    let t = 1000;
    const reviver = createUplinkReviver(defaultUbusClient, () => t);
    assert.equal(await reviver.tick(), false, 'first sighting only');
    t += 10;
    assert.equal(await reviver.tick(), false, 'still within stuckMs');
    t += 30;
    assert.equal(await reviver.tick(), true);
    assert.deepEqual(ifCalls(), ['down', 'up']);
    t += 100;
    assert.equal(await reviver.tick(), false, 'never twice');
    assert.deepEqual(ifCalls(), ['down', 'up']);
  } finally {
    router.restore();
  }
});

test('apply: a stuck Wi-Fi uplink is brought back and the change is confirmed (HW-22, MTU on wwan)', async () => {
  const { router, ifCalls, isStuck } = uplinkRouter({ stuckAfterApply: true });
  try {
    await uciSet('network', 'wwan', { mtu: '1400' });
    await applyWithVerifiedConfirm({ configs: ['network'] });
    assert.deepEqual(ifCalls(), ['down', 'up']);
    assert.equal(isStuck(), false);
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'confirm'), 'kept');
  } finally {
    router.restore();
  }
});

test('rollback: a Wi-Fi uplink left stuck by the restored config is brought back', async () => {
  const { router, ifCalls, isStuck } = uplinkRouter({ stuckAfterRollback: true });
  try {
    await defaultUbusClient.call('uci', 'rollback', {});
    assert.deepEqual(await reviveAfterRollback(defaultUbusClient, ['network']), ['wwan']);
    assert.deepEqual(ifCalls(), ['down', 'up']);
    assert.equal(isStuck(), false);
  } finally {
    router.restore();
  }
});

test('rollback: nothing is touched without a Wi-Fi client, outside network/wireless, or when healthy', async () => {
  const none = uplinkRouter({ stuckAfterRollback: true, sta: false });
  try {
    await defaultUbusClient.call('uci', 'rollback', {});
    assert.deepEqual(await reviveAfterRollback(defaultUbusClient, ['network']), []);
    assert.equal(none.router.calls.some((c) => c.object === 'network.interface'), false, 'no dump read');
  } finally {
    none.router.restore();
  }
  const fw = uplinkRouter({ stuckAfterRollback: true });
  try {
    await defaultUbusClient.call('uci', 'rollback', {});
    assert.deepEqual(await reviveAfterRollback(defaultUbusClient, ['firewall']), []);
    assert.deepEqual(fw.ifCalls(), []);
  } finally {
    fw.router.restore();
  }
  const ok = uplinkRouter();
  try {
    assert.deepEqual(await reviveAfterRollback(defaultUbusClient, ['network']), []);
    assert.deepEqual(ok.ifCalls(), []);
  } finally {
    ok.router.restore();
  }
});

test('both rollback paths (Revert/timeout and the verified-confirm undo) watch the uplink', () => {
  const src = readFileSync(new URL('../src/lib/confirm.ts', import.meta.url), 'utf8');
  assert.equal(src.match(/void reviveAfterRollback\(client, configs\);/g)?.length, 2);
  const acl = JSON.parse(
    readFileSync(new URL('../openwrt/files/usr/share/rpcd/acl.d/flux.json', import.meta.url), 'utf8')
  ) as Record<string, { write?: { ubus?: Record<string, string[]> } }>;
  const granted = Object.values(acl).some((r) => {
    const m = r.write?.ubus?.['network.interface.*'] ?? [];
    return m.includes('up') && m.includes('down');
  });
  assert.ok(granted, 'flux ACL grants network.interface.* up/down');
});
