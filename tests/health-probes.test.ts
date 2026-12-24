// U-TD1: health probes before `uci confirm` (TO_DO item 1). Pure rules, budget, and both confirm paths
// against the shared mock router: a service that stops running is never confirmed; the router rolls back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'svelte/store';
import { createMockRouter } from './helpers/mockRouter';
import { uciSet, uciApplyRollback } from '../src/lib/ubus';
import {
  applyWithVerifiedConfirm,
  confirmState,
  keepChanges,
  revertChanges,
  RollbackPendingError,
  startRollbackConfirm
} from '../src/lib/confirm';
import {
  evaluateHealth,
  healthFailureText,
  healthUnknownText,
  intentFrom,
  probeBudgetMs,
  probeScope,
  setHealthTiming,
  type ProbeIntent,
  type ServiceSnapshot
} from '../src/lib/healthProbes';
import { TIMEOUT_MS } from '../src/lib/defaults';

const noIntent: ProbeIntent = { radiosOff: [], ifacesOff: [], netOff: [], ifacesInConfig: null, netInConfig: null };
const radio = (up: boolean, running: Record<string, string>) => ({ up, running });

test('probeScope: only wireless, network and dhcp are probed', () => {
  assert.deepEqual(probeScope(['firewall', 'dhcp', 'wireless']), ['wireless', 'dhcp']);
  assert.deepEqual(probeScope(['system', 'firewall']), []);
});

test('wireless: an SSID that stops running fails; switched off or removed on purpose does not', () => {
  const before: ServiceSnapshot = {
    wireless: { radio0: radio(true, { home: 'Home', guest: 'Guest' }), radio1: radio(false, {}) }
  };
  const lost: ServiceSnapshot = { wireless: { radio0: radio(true, { home: 'Home' }), radio1: radio(false, {}) } };
  const [r] = evaluateHealth(['wireless'], before, lost, noIntent);
  assert.deepEqual(r, { service: 'wireless', state: 'fail', missing: ['Guest'] });
  assert.equal(healthFailureText([r!]), 'Wi-Fi did not come back: Guest');
  // disabled on purpose, or the section was deleted
  assert.equal(evaluateHealth(['wireless'], before, lost, { ...noIntent, ifacesOff: ['guest'] })[0]!.state, 'ok');
  assert.equal(evaluateHealth(['wireless'], before, lost, { ...noIntent, ifacesInConfig: ['home'] })[0]!.state, 'ok');
  // whole radio down: every SSID on it is missing, unless the radio was switched off
  const down: ServiceSnapshot = { wireless: { radio0: radio(false, {}) } };
  assert.deepEqual(evaluateHealth(['wireless'], before, down, noIntent)[0]!.missing, ['Home', 'Guest']);
  assert.equal(evaluateHealth(['wireless'], before, down, { ...noIntent, radiosOff: ['radio0'] })[0]!.state, 'ok');
  // a radio that was down before (radio1) cannot fail the change
  assert.equal(
    evaluateHealth(['wireless'], before, { wireless: { radio0: radio(true, { home: 'H', guest: 'G' }) } }, noIntent)[0]!
      .state,
    'ok'
  );
});

test('network: an interface that was up and is now down fails; down before, auto=0 or removed is fine', () => {
  const before: ServiceSnapshot = { network: ['lan', 'wan'] };
  assert.deepEqual(evaluateHealth(['network'], before, { network: ['lan'] }, noIntent)[0], {
    service: 'network',
    state: 'fail',
    missing: ['wan']
  });
  assert.equal(
    evaluateHealth(['network'], { network: ['lan'] }, { network: ['lan'] }, noIntent)[0]!.state,
    'ok',
    'WAN already down'
  );
  assert.equal(
    evaluateHealth(['network'], before, { network: ['lan'] }, { ...noIntent, netOff: ['wan'] })[0]!.state,
    'ok'
  );
  assert.equal(
    evaluateHealth(['network'], before, { network: ['lan'] }, { ...noIntent, netInConfig: ['lan'] })[0]!.state,
    'ok'
  );
});

test('dhcp: fewer running dnsmasq instances fails; unknown when a read failed', () => {
  assert.equal(evaluateHealth(['dhcp'], { dhcp: 1 }, { dhcp: 0 }, noIntent)[0]!.state, 'fail');
  assert.equal(evaluateHealth(['dhcp'], { dhcp: 1 }, { dhcp: 1 }, noIntent)[0]!.state, 'ok');
  const r = evaluateHealth(['dhcp', 'network'], {}, { dhcp: 1, network: [] }, noIntent);
  assert.deepEqual(
    r.map((x) => x.state),
    ['unknown', 'unknown']
  );
  assert.equal(healthUnknownText(r), 'Could not check DHCP and DNS, Network after the change.');
  assert.equal(healthFailureText(r), '');
});

test('intentFrom reads disabled radios/SSIDs, auto=0 interfaces, and what is still configured', () => {
  const i = intentFrom(
    {
      radio0: { '.type': 'wifi-device', disabled: '1' },
      radio1: { '.type': 'wifi-device' },
      home: { '.type': 'wifi-iface', disabled: '1' },
      guest: { '.type': 'wifi-iface' }
    },
    { lan: { '.type': 'interface' }, wan6: { '.type': 'interface', auto: '0' }, br: { '.type': 'device' } }
  );
  assert.deepEqual(i, {
    radiosOff: ['radio0'],
    ifacesOff: ['home'],
    netOff: ['wan6'],
    ifacesInConfig: ['home', 'guest'],
    netInConfig: ['lan', 'wan6']
  });
  assert.deepEqual(intentFrom(null, null).netInConfig, null, 'config not readable: nothing counts as removed');
});

test('probe budget (user Q1): 45 s, 75 s when an enabled 5 GHz radio may run a DFS check', () => {
  setHealthTiming({ budgetMs: TIMEOUT_MS.healthProbe, dfsBudgetMs: TIMEOUT_MS.healthProbeDfs });
  try {
    const dev = (o: Record<string, string>) => ({ r: { '.type': 'wifi-device', ...o } });
    assert.equal(TIMEOUT_MS.healthProbe, 45_000);
    assert.equal(TIMEOUT_MS.healthProbeDfs, 75_000);
    assert.equal(probeBudgetMs(['network'], dev({ band: '5g', channel: 'auto' })), 45_000, 'no Wi-Fi in the change');
    assert.equal(probeBudgetMs(['wireless'], dev({ band: '5g', channel: 'auto' })), 75_000);
    assert.equal(probeBudgetMs(['wireless'], dev({ band: '5g', channel: '100' })), 75_000);
    assert.equal(probeBudgetMs(['wireless'], dev({ band: '5g', channel: '36' })), 45_000);
    assert.equal(probeBudgetMs(['wireless'], dev({ band: '2g', channel: 'auto' })), 45_000);
    assert.equal(probeBudgetMs(['wireless'], dev({ band: '5g', channel: 'auto', disabled: '1' })), 45_000);
  } finally {
    setHealthTiming({ budgetMs: 200, dfsBudgetMs: 200, intervalMs: 20 });
  }
});

/** Mock router whose WAN goes down after `uci apply` when `breakWan` is set. */
function routerWithWan(breakWan: boolean) {
  let applied = false;
  const router = createMockRouter({
    uci: { network: { lan: { '.type': 'interface', proto: 'static' }, wan: { '.type': 'interface', proto: 'dhcp' } } },
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          { interface: 'loopback', up: true },
          { interface: 'lan', up: true },
          { interface: 'wan', up: !(breakWan && applied) }
        ]
      }),
      'uci.apply': () => {
        applied = true;
        return {};
      }
    }
  });
  return router;
}
const called = (router: ReturnType<typeof createMockRouter>, method: string, from = 0) =>
  router.calls.slice(from).some((c) => c.object === 'uci' && c.method === method);

test('applyWithVerifiedConfirm: an interface that does not come back is not confirmed and is rolled back', async () => {
  const router = routerWithWan(true);
  try {
    await uciSet('network', 'wan', { proto: 'dhcp' });
    await assert.rejects(applyWithVerifiedConfirm({ configs: ['network'] }), (e: unknown) => {
      assert.ok(e instanceof RollbackPendingError);
      assert.match((e as Error).message, /^Network did not come back: wan\. The change was not kept/);
      return true;
    });
    assert.equal(called(router, 'confirm'), false, 'never confirmed');
    assert.equal(called(router, 'rollback'), true, 'rolled back right away');
    const dumps = router.calls.filter((c) => c.object === 'network.interface' && c.method === 'dump').length;
    assert.ok(dumps >= 2, 'snapshot before apply + checks after');
  } finally {
    router.restore();
  }
});

test('applyWithVerifiedConfirm: services back → confirmed; a change outside the probed configs is not probed', async () => {
  const router = routerWithWan(false);
  try {
    await uciSet('network', 'wan', { proto: 'dhcp' });
    await applyWithVerifiedConfirm({ configs: ['network'] });
    assert.equal(called(router, 'confirm'), true);
    const mark = router.calls.length;
    await uciSet('network', 'lan', { proto: 'static' });
    router.uci.firewall = { r: { '.type': 'rule' } };
    await uciSet('firewall', 'r', { target: 'ACCEPT' });
    await applyWithVerifiedConfirm({ configs: ['firewall'] });
    assert.equal(called(router, 'confirm', mark), true);
  } finally {
    router.restore();
  }
});

test('Keep: a service that does not come back is reverted instead of confirmed', async () => {
  const router = routerWithWan(true);
  try {
    if (get(confirmState).active) await revertChanges();
    await uciSet('network', 'wan', { proto: 'dhcp' });
    await uciApplyRollback(60);
    startRollbackConfirm('WAN settings', { timeout: 60, configs: ['network'] });
    const mark = router.calls.length;
    await keepChanges();
    assert.equal(called(router, 'confirm', mark), false);
    assert.equal(called(router, 'rollback', mark), true);
    assert.equal(get(confirmState).lifecycle, 'rolled-back');
    assert.equal(get(confirmState).active, false);
  } finally {
    router.restore();
  }
});

test('Keep: services back → confirmed as before', async () => {
  const router = routerWithWan(false);
  try {
    if (get(confirmState).active) await revertChanges();
    await uciSet('network', 'wan', { proto: 'dhcp' });
    await uciApplyRollback(60);
    startRollbackConfirm('WAN settings', { timeout: 60, configs: ['network'] });
    await keepChanges();
    assert.equal(get(confirmState).lifecycle, 'confirmed');
  } finally {
    router.restore();
  }
});

test('both clients (this router and Beacons) snapshot before apply; Wi-Fi changes get a 90 s window', () => {
  const ubus = readFileSync(new URL('../src/lib/ubus.ts', import.meta.url), 'utf8');
  assert.match(ubus, /await runBeforeApply\(defaultUbusClient, \[\.\.\.staged\], true\);/);
  assert.match(ubus, /await runBeforeApply\(client, \[\.\.\.remoteStaged\], true\);/);
  const tx = readFileSync(new URL('../src/lib/uciTx.ts', import.meta.url), 'utf8');
  assert.match(tx, /configs\.includes\('wireless'\) \? APPLY_WINDOW_S\.wireless : APPLY_WINDOW_S\.default/);
});

// HIL HW-4: Operation Mode -> Wired Access Point deletes the Wi-Fi uplink SSID (wifinet2 -> wwan) on
// purpose. wwan stays in /etc/config/network but can no longer come up; Keep must not revert for that.
test('intentFrom: an interface left without any link (no device, no enabled SSID) counts as switched off', () => {
  const network = {
    lan: { '.type': 'interface', proto: 'static', device: 'br-lan' },
    wwan: { '.type': 'interface', proto: 'dhcp' },
    iot: { '.type': 'interface', proto: 'static' },
    wg0: { '.type': 'interface', proto: 'wireguard' },
    legacy: { '.type': 'interface', proto: 'dhcp', ifname: 'eth1' }
  };
  const wireless = {
    radio0: { '.type': 'wifi-device' },
    radio1: { '.type': 'wifi-device', disabled: '1' },
    home: { '.type': 'wifi-iface', device: 'radio0', network: 'lan' },
    iotap: { '.type': 'wifi-iface', device: 'radio0', network: ['iot'] },
    sta: { '.type': 'wifi-iface', device: 'radio1', network: 'wwan', mode: 'sta' }
  };
  const i = intentFrom(wireless, network);
  assert.deepEqual(i.netOff, ['wwan'], 'wwan only rode on an SSID whose radio is now off');
  assert.ok(!i.netOff.includes('iot'), 'still attached to an enabled SSID');
  assert.ok(!i.netOff.includes('wg0'), 'a protocol that makes its own device is never skipped');
  assert.ok(!i.netOff.includes('legacy'), 'a legacy ifname is its own link');

  const { sta: _gone, ...noSta } = wireless;
  assert.deepEqual(intentFrom({ ...noSta, radio1: { '.type': 'wifi-device' } }, network).netOff, ['wwan'], 'SSID deleted');
  assert.deepEqual(intentFrom({ ...wireless, radio1: { '.type': 'wifi-device' } }, network).netOff, [], 'uplink SSID still on');
  assert.deepEqual(intentFrom(null, network).netOff, [], 'wireless unreadable: nothing is skipped');

  // End to end through evaluateHealth: wwan was up before, is gone after, and the change removed its SSID.
  const before: ServiceSnapshot = { network: ['lan', 'wwan'] };
  const after: ServiceSnapshot = { network: ['lan'] };
  assert.equal(evaluateHealth(['network'], before, after, i)[0].state, 'ok');
  assert.equal(evaluateHealth(['network'], before, { network: [] }, i)[0].state, 'fail', 'lan must still come back');
});
