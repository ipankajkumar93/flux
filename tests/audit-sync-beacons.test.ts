import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  applyAuditFixes,
  auditRouterSnapshot,
  computeConfigDrift,
  isWeakWifiPassphrase,
  runFleetConfigAudit,
  type RouterRawSnapshot
} from '../src/lib/audit';
import { resetAllBeaconSessions, signInBeacon } from '../src/lib/beaconSession';
import {
  clearBeaconOutOfSync,
  meshSyncState,
  removeBeaconFromNetwork,
  syncAdoptedBeacons
} from '../src/lib/meshSync';
import { HUBS, resolveRoute } from '../src/lib/nav';
import { mockCall } from '../src/lib/mockUbus';
import { createMockRouter } from './helpers/mockRouter';

test('isWeakWifiPassphrase rejects short & dictionary keys and accepts 12+ random keys', () => {
  assert.equal(isWeakWifiPassphrase('short'), true);
  assert.equal(isWeakWifiPassphrase('password123'), true);
  assert.equal(isWeakWifiPassphrase('FluxMesh!2026'), false);
});

test('auditRouterSnapshot catches security exposures, quiet offloading/clock/country bugs, and AP DHCP drift', () => {
  const gw: RouterRawSnapshot = {
    ip: '192.168.1.1',
    name: 'OpenWrt',
    role: 'gateway',
    profileRev: 'rev1234',
    wireless: {
      radio0: { '.type': 'wifi-device', band: '5g', country: 'US' },
      default_radio0: { '.type': 'wifi-iface', mode: 'ap', network: 'lan', ssid: 'Home-5G', encryption: 'psk', key: '12345678', wps_pushbutton: '1', ieee80211r: '0' }
    },
    firewall: {
      wan_zone: { '.type': 'zone', name: 'wan', input: 'ACCEPT', forward: 'REJECT' },
      bad_fwd: { '.type': 'forwarding', src: 'guest', dest: 'lan' },
      defaults: { '.type': 'defaults', flow_offloading: '1', flow_offloading_hw: '1' }
    },
    sqm: { eth1: { '.type': 'queue', enabled: '1' } },
    dhcp: { '@dnsmasq[0]': { '.type': 'dnsmasq', rebind_protection: '0' } },
    uhttpd: { main: { '.type': 'uhttpd', cert: '/etc/uhttpd.crt', redirect_https: '0' } },
    network: { lan: { '.type': 'interface', ipaddr: '192.168.1.1', netmask: '255.255.255.0' } },
    wanDump: { 'ipv4-address': [{ address: '192.168.1.50', mask: 24 }] },
    sysInfo: { root: { total: 10000, free: 500 } },
    routerEpochSec: 1700000000,
    buildDateSec: 1790000000
  };

  const summary = auditRouterSnapshot(gw, {
    gatewayIp: '192.168.1.1',
    gatewayCountry: 'US',
    gatewayProfileRev: 'rev1234',
    hasAdoptedBeacons: true
  });

  const ids = new Set(summary.findings.map((f) => f.ruleId));
  assert.ok(ids.has('wan-open-input'));
  assert.ok(ids.has('guest-iot-lan-leak'));
  assert.ok(ids.has('legacy-wifi-enc'));
  assert.ok(ids.has('weak-wifi-key'));
  assert.ok(ids.has('wps-enabled'));
  assert.ok(ids.has('fast-roaming-off'));
  assert.ok(ids.has('plain-http-ui'));
  assert.ok(ids.has('offload-bypasses-sqm'));
  assert.ok(ids.has('dns-rebind-off'));
  assert.ok(ids.has('clock-drift'));
  assert.ok(ids.has('wan-lan-overlap'));
  assert.ok(ids.has('critical-flash'));
});

test('computeConfigDrift matches SSIDs semantically across mismatched cfg IDs, respects roles, and never exposes secrets', () => {
  const secretKey = 'SuperSecretPassphrase!99';
  const gw: RouterRawSnapshot = {
    ip: '192.168.1.1',
    name: 'Gateway',
    role: 'gateway',
    profileRev: 'revAAA',
    wireless: {
      radio0: { '.type': 'wifi-device', band: '5g', country: 'IN' },
      cfg0100: { '.type': 'wifi-iface', mode: 'ap', network: 'lan', ssid: 'FluxNet', encryption: 'sae-mixed', key: secretKey, ieee80211r: '1' }
    }
  };
  const adoptedMatching: RouterRawSnapshot = {
    ip: '192.168.1.2',
    name: 'office-beacon',
    role: 'adopt',
    profileRev: 'revAAA',
    dhcp: { lan: { '.type': 'dhcp', ignore: '1' } },
    wireless: {
      radio0: { '.type': 'wifi-device', band: '5g', country: 'IN' },
      wifinet9: { '.type': 'wifi-iface', mode: 'ap', network: 'lan', ssid: 'FluxNet', encryption: 'sae-mixed', key: secretKey, ieee80211r: '1' }
    }
  };
  const driftMatch = computeConfigDrift(gw, adoptedMatching);
  assert.equal(driftMatch.filter((d) => d.status === 'differs').length, 0);
  const pskEntry = driftMatch.find((d) => d.key === 'psk:FluxNet');
  assert.equal(pskEntry?.status, 'match');
  assert.equal(JSON.stringify(driftMatch).includes(secretKey), false, 'Secrets must never appear in drift output');

  const monitoredDiffCountry: RouterRawSnapshot = {
    ip: '192.168.1.3',
    name: 'upstairs-router',
    role: 'monitor',
    system: { ntp: { server: ['192.168.1.1'] } },
    wireless: {
      radio0: { '.type': 'wifi-device', band: '5g', country: 'US' },
      default_radio0: { '.type': 'wifi-iface', mode: 'ap', network: 'lan', ssid: 'OwnUpstairs', encryption: 'sae-mixed', key: 'AnotherPass123!' }
    }
  };
  const driftMonitor = computeConfigDrift(gw, monitoredDiffCountry);
  assert.equal(driftMonitor.find((d) => d.key === 'country')?.status, 'differs');
  assert.equal(driftMonitor.find((d) => d.key === 'monitor-ssids')?.status, 'expected_role');
});

test('syncAdoptedBeacons pushes leaf-first to signed-in APs and marks unsigned/offline APs Out of sync (Option B)', async () => {
  const calls: string[] = [];
  const router = createMockRouter({
    handlers: {
      'flux.mesh.status': (p) => mockCall('flux.mesh', 'status', p),
      'flux.mesh.nodes': (p) => mockCall('flux.mesh', 'nodes', p),
      'flux.ap.call': (p) => {
        const ip = String((p as any).ip || '');
        const method = String((p as any)?.body?.params?.[2] || '');
        if (method === 'sync_wifi') calls.push(ip);
        return mockCall('flux.ap', 'call', p);
      },
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'uci.get': (p) => mockCall('uci', 'get', p)
    }
  });
  resetAllBeaconSessions();
  clearBeaconOutOfSync('192.168.1.2');
  clearBeaconOutOfSync('192.168.1.4');
  clearBeaconOutOfSync('192.168.1.5');

  try {
    // Sign in only to office-beacon (.2) and wireless loft-ap (.5); leave garage-ap (.4) unsigned
    await signInBeacon('192.168.1.2', 'root', 'secret');
    await signInBeacon('192.168.1.5', 'root', 'secret');

    const res = await syncAdoptedBeacons();
    // loft-ap (.5) is wireless backhaul so leaf-first runs before wired office-beacon (.2)
    assert.deepEqual(calls, ['192.168.1.5', '192.168.1.2']);
    assert.deepEqual(res.syncedIps.sort(), ['192.168.1.2', '192.168.1.5']);
    assert.deepEqual(res.outOfSyncIps, ['192.168.1.4']);
    assert.deepEqual(get(meshSyncState).outOfSyncIps, ['192.168.1.4']);
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
});

test('applyAuditFixes respects external LuCI edits and updates Config Health state cleanly', async () => {
  let externalChanges = { firewall: [['set', 'firewall', 'wan_zone']] };
  const router = createMockRouter({
    uci: {
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', country: 'US' },
        default_radio0: { '.type': 'wifi-iface', mode: 'ap', network: 'lan', ssid: 'Home-5G', encryption: 'sae-mixed', key: 'FluxRouter1!', ieee80211r: '1' }
      },
      firewall: {
        wan_zone: { '.type': 'zone', name: 'wan', input: 'ACCEPT' }
      }
    },
    handlers: {
      'uci.changes': () => ({ changes: externalChanges }),
      'flux.mesh.status': () => ({ role: 'standalone' }),
      'flux.mesh.nodes': () => ({ nodes: [] }),
      'flux.mesh.info': () => ({ usteer: true, dawn: false }),
      'uci.apply': () => ({}),
      'uci.confirm': () => ({}),
      'luci.getUnixtime': () => ({ result: Math.floor(Date.now() / 1000) }),
      'system.info': () => ({ localtime: Math.floor(Date.now() / 1000) }),
      'system.board': () => ({ hostname: 'Gateway', release: { builddate: '1792273538' } })
    }
  });

  try {
    const report = await runFleetConfigAudit();
    const wanFinding = report.findings.find((f) => f.ruleId === 'wan-open-input');
    assert.ok(wanFinding);

    // Blocked when external uncommitted edits exist outside Flux
    const blockedRes = await applyAuditFixes([wanFinding!], { gatewayIp: report.gatewayIp });
    assert.equal(blockedRes.applied, 0);
    assert.equal(blockedRes.failed.length, 1);
    assert.ok(blockedRes.failed[0].error.includes('Uncommitted changes'));

    // Succeeds cleanly once external edits clear
    externalChanges = {} as any;
    const okRes = await applyAuditFixes([wanFinding!], { gatewayIp: report.gatewayIp });
    assert.equal(okRes.applied, 1);
    assert.equal(okRes.failed.length, 0);
    assert.equal(router.uci.firewall.wan_zone.input, 'REJECT');
  } finally {
    router.restore();
  }
});

test('removeBeaconFromNetwork removes beacon, triggers leave w/ safe snapshot restore, and drops stale Gateway node', async () => {
  let leaveParams: any = null;
  let removedIp = '';
  const router = createMockRouter({
    handlers: {
      'flux.ap.probe': () => ({ ok: true, scheme: 'https', tls: true }),
      'flux.ap.call': (p: any) => {
        const method = p?.body?.params?.[2];
        if (method === 'session.login') {
          return { ok: true, scheme: 'https', response: { result: [0, { ubus_rpc_session: 'mockbeacon_192_168_1_2' }] } };
        }
        if (method === 'flux.mesh' || p?.body?.params?.[1] === 'flux.mesh') {
          leaveParams = p?.body?.params?.[3];
          return { ok: true, scheme: 'https', response: { result: [0, { ok: true }] } };
        }
        return { ok: true, scheme: 'https', response: { result: [0, {}] } };
      },
      'flux.mesh.remove_node': (p: any) => {
        removedIp = String(p.ip || '');
        return { ok: true };
      }
    }
  });
  resetAllBeaconSessions();
  try {
    await signInBeacon('192.168.1.2', 'root', 'secret');
    const out = await removeBeaconFromNetwork({
      ip: '192.168.1.2',
      name: 'office-beacon',
      mode: 'adopt',
      restoreSnapshot: true,
      gatewayIp: '192.168.1.1',
      gatewayMask: '255.255.255.0',
      usedIps: ['192.168.1.2']
    });
    assert.equal(out.remoteCleared, true);
    assert.equal(out.snapshotRestored, true);
    assert.equal(out.gatewayRemoved, true);
    assert.equal(removedIp, '192.168.1.2');
    assert.equal(leaveParams?.restore_snapshot, true);
  } finally {
    resetAllBeaconSessions();
    router.restore();
  }
});

test('Navigation maps Config Health inside hub-diag without adding a Config Drift tab', () => {
  const diagTabs = HUBS['hub-diag'].tabs.map((t) => t.id);
  assert.deepEqual(diagTabs, ['doctor', 'health', 'diag', 'log']);
  assert.deepEqual(resolveRoute('health'), { id: 'hub-diag', tab: 'health' });
});
