import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { get } from 'svelte/store';
import {
  applyAuditFixes,
  auditRouterSnapshot,
  computeConfigDrift,
  isWeakWifiPassphrase,
  runFleetConfigAudit,
  type RouterRawSnapshot
} from '../src/lib/audit';
import { isBeaconTrusted, resetAllBeaconSessions, signInBeacon, signOutBeacon } from '../src/lib/beaconSession';
import {
  clearBeaconOutOfSync,
  meshSyncState,
  readGatewayMainWifiProfile,
  removeBeaconFromNetwork,
  waitForStandalone,
  syncAdoptedBeacons,
  syncSingleAdoptedBeacon
} from '../src/lib/meshSync';
import { HUBS, resolveRoute } from '../src/lib/nav';
import { mockCall } from '../src/lib/mockUbus';
import { login, logout } from '../src/lib/ubus';
import { createMockRouter, apCallBody, type MockUciSection } from './helpers/mockRouter';
import { fixture } from './helpers/fixture';

/** A `flux.ap.call` relay reply from the demo mock: the beacon's JSON-RPC reply in `response`. */
type ApRelayReply = { response?: { result?: [number, { ok?: boolean; mode?: string; values?: Record<string, MockUciSection> }] } };
/** The client waitForStandalone polls (only `call` is used). */
type BeaconClient = Parameters<typeof waitForStandalone>[0];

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
    wanDump: fixture({ 'ipv4-address': [{ address: '192.168.1.50', mask: 24 }] }),
    sysInfo: fixture({ root: { total: 10000, free: 500 } }),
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
  // HW-122: a device limit alone counts too (Flux stores it as bw_limit); one that is off does not.
  const limited = (enabled: string) =>
    auditRouterSnapshot({ ...gw, sqm: {}, flux: { l: { '.type': 'bw_limit', mac: 'AA:BB:CC:00:00:01', enabled } } }, { gatewayIp: '192.168.1.1' })
      .findings.some((f) => f.ruleId === 'offload-bypasses-sqm');
  assert.deepEqual([limited('1'), limited('0')], [true, false]);
  assert.ok(ids.has('dns-rebind-off'));
  assert.ok(ids.has('clock-drift'));
  assert.ok(ids.has('wan-lan-overlap'));
  assert.ok(ids.has('critical-flash'));

  // Driver default ('') on Gateway catches mismatch when a beacon still has an explicit country
  const apMismatch = auditRouterSnapshot(
    {
      ip: '192.168.1.2',
      name: 'office-beacon',
      role: 'adopt',
      wireless: { radio0: { '.type': 'wifi-device', band: '5g', country: 'US' } }
    },
    { gatewayIp: '192.168.1.1', gatewayCountry: '', gatewayProfileRev: '', hasAdoptedBeacons: true }
  );
  const countryFinding = apMismatch.findings.find((f) => f.ruleId === 'country-mismatch');
  assert.ok(countryFinding);
  assert.match(countryFinding!.fixLabel || '', /Driver default/);
  assert.equal(countryFinding!.meta?.country, '');

  // Stock OpenWrt ICMP / IGMP / ICMPv6 WAN rules must NEVER be flagged as wan-open-admin-rule,
  // and disabled stock rules surface restore-stock-icmp-rule info fix.
  const stockFw = auditRouterSnapshot(
    {
      ip: '192.168.1.1',
      name: 'Gateway',
      role: 'gateway',
      firewall: {
        ping: { '.type': 'rule', name: 'Allow-Ping', src: 'wan', proto: 'icmp', target: 'ACCEPT' },
        igmp: { '.type': 'rule', name: 'Allow-IGMP', src: 'wan', proto: 'igmp', target: 'ACCEPT' },
        icmpv6: { '.type': 'rule', name: 'Allow-ICMPv6-Input', src: 'wan', proto: 'icmp', family: 'ipv6', target: 'ACCEPT', enabled: '0' },
        sshOpen: { '.type': 'rule', name: 'Allow-SSH', src: 'wan', proto: 'tcp', dest_port: '22', target: 'ACCEPT' }
      }
    },
    { gatewayIp: '192.168.1.1' }
  );
  assert.equal(stockFw.findings.filter((f) => f.ruleId === 'wan-open-admin-rule').length, 1);
  assert.equal(stockFw.findings.find((f) => f.ruleId === 'wan-open-admin-rule')?.meta?.section, 'sshOpen');
  assert.equal(stockFw.findings.find((f) => f.ruleId === 'restore-stock-icmp-rule')?.meta?.section, 'icmpv6');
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

  // Dual-band / All-band SSID + duplicate stale sections on Adopted AP must always yield strictly unique drift keys
  const gwDual: RouterRawSnapshot = {
    ip: '192.168.1.1',
    name: 'Gateway',
    role: 'gateway',
    profileRev: 'revDual',
    wireless: {
      radio0: { '.type': 'wifi-device', band: '2g', country: 'IN' },
      radio1: { '.type': 'wifi-device', band: '5g', country: 'IN' },
      if0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'DualBand', encryption: 'sae-mixed', key: secretKey, ieee80211r: '1' },
      if1: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'DualBand', encryption: 'sae-mixed', key: secretKey, ieee80211r: '1' }
    }
  };
  const apDualDupes: RouterRawSnapshot = {
    ip: '192.168.1.2',
    name: 'child-ap',
    role: 'adopt',
    profileRev: 'revDual',
    dhcp: { lan: { '.type': 'dhcp', ignore: '1' } },
    wireless: {
      radio0: { '.type': 'wifi-device', band: '2g', country: 'IN' },
      radio1: { '.type': 'wifi-device', band: '5g', country: 'IN' },
      a0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'DualBand', encryption: 'sae-mixed', key: secretKey, ieee80211r: '1' },
      a1: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'DualBand', encryption: 'sae-mixed', key: secretKey, ieee80211r: '1' },
      a2: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'DualBand', encryption: 'sae-mixed', key: secretKey, ieee80211r: '1' },
      a3: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'DualBand', encryption: 'sae-mixed', key: secretKey, ieee80211r: '1' }
    }
  };
  const driftDual = computeConfigDrift(gwDual, apDualDupes);
  assert.equal(new Set(driftDual.map((d) => d.key)).size, driftDual.length, 'Config drift keys must stay unique for All-band & duplicate SSIDs');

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
        const ip = String(p.ip || '');
        const method = String(apCallBody(p).params[2] || '');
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
  let externalChanges: Record<string, string[][]> = { firewall: [['set', 'firewall', 'wan_zone']] };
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
    externalChanges = {};
    const okRes = await applyAuditFixes([wanFinding!], { gatewayIp: report.gatewayIp });
    assert.equal(okRes.applied, 1);
    assert.equal(okRes.failed.length, 0);
    assert.equal(router.uci.firewall.wan_zone.input, 'REJECT');
  } finally {
    router.restore();
  }
});

test('removeBeaconFromNetwork removes beacon, triggers leave w/ safe snapshot restore, and drops stale Gateway node', async () => {
  let leaveParams: { restore_snapshot?: unknown } | null = null;
  // Read through a function: the mock handler sets leaveParams, which TypeScript's narrowing can't see.
  const lastLeave = () => leaveParams;
  let removedIp = '';
  const router = createMockRouter({
    handlers: {
      'session.login': () => ({
        ubus_rpc_session: 'mockgw_sess',
        data: { username: 'root' },
        acls: { 'access-group': { flux: ['read', 'write'] } }
      }),
      'flux.ap.probe': () => ({ ok: true, scheme: 'https', tls: true }),
      'flux.ap.call': (p: Record<string, unknown>) => {
        const method = apCallBody(p).params[2];
        if (method === 'session.login') {
          return { ok: true, scheme: 'https', response: { result: [0, { ubus_rpc_session: 'mockbeacon_192_168_1_2' }] } };
        }
        if (method === 'flux.mesh' || apCallBody(p).params[1] === 'flux.mesh') {
          leaveParams = apCallBody(p).params[3] as { restore_snapshot?: unknown } | null;
          return { ok: true, scheme: 'https', response: { result: [0, { ok: true }] } };
        }
        return { ok: true, scheme: 'https', response: { result: [0, {}] } };
      },
      'flux.mesh.remove_node': (p: Record<string, unknown>) => {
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
    assert.equal(lastLeave()?.restore_snapshot, true);

    // S-10: removing a node the admin never confirmed must NOT send it the Gateway password
    // (a rogue announcer is exactly what you would click Remove on): gateway-side removal only.
    resetAllBeaconSessions();
    await login('root', 'secret');
    leaveParams = null;
    removedIp = '';
    // HIL HW-6: online + not signed in -> nothing changes anywhere; the UI asks for a sign-in first
    // (dropping only the Gateway entry orphaned a router that still ran as an Adopted AP).
    const outNeedsSignIn = await removeBeaconFromNetwork({
      ip: '192.168.1.2',
      name: 'office-beacon',
      mode: 'adopt',
      restoreSnapshot: true,
      online: true,
      gatewayIp: '192.168.1.1',
      gatewayMask: '255.255.255.0',
      usedIps: ['192.168.1.2']
    });
    assert.equal(outNeedsSignIn.needsSignIn, true);
    assert.equal(outNeedsSignIn.gatewayRemoved, false);
    assert.equal(outNeedsSignIn.remoteCleared, false);
    assert.equal(removedIp, '', 'Gateway entry kept');
    assert.equal(leaveParams, null, 'no leave call and no password sent');
    assert.match(outNeedsSignIn.message, /Nothing was changed/);

    // Explicit "only drop it from this list" (a router you do not recognise): Gateway-side only, honest message.
    const outUnconfirmed = await removeBeaconFromNetwork({
      ip: '192.168.1.2',
      name: 'office-beacon',
      mode: 'adopt',
      restoreSnapshot: false,
      online: true,
      dropOnly: true,
      gatewayIp: '192.168.1.1',
      gatewayMask: '255.255.255.0',
      usedIps: ['192.168.1.2']
    });
    assert.equal(outUnconfirmed.remoteCleared, false);
    assert.equal(outUnconfirmed.gatewayRemoved, true);
    assert.equal(leaveParams, null, 'no leave call: the node was never signed in');
    assert.match(outUnconfirmed.message, /keeps its mesh settings/);

    // Offline (Gateway's view): its stale entry is dropped without a sign-in, with the same honest message.
    removedIp = '';
    const outOffline = await removeBeaconFromNetwork({ ip: '192.168.1.2', name: 'office-beacon', online: false });
    assert.equal(outOffline.gatewayRemoved, true);
    assert.equal(removedIp, '192.168.1.2');
    assert.match(outOffline.message, /did not leave the mesh/);

    // Once confirmed (explicit "use my Gateway password"), the Gateway login signs it in for a clean leave.
    await signInBeacon('192.168.1.2', 'root', 'secret');
    await signOutBeacon('192.168.1.2');
    leaveParams = null;
    removedIp = '';
    const outPreserve = await removeBeaconFromNetwork({
      ip: '192.168.1.2',
      name: 'office-beacon',
      mode: 'adopt',
      restoreSnapshot: false,
      gatewayIp: '192.168.1.1',
      gatewayMask: '255.255.255.0',
      usedIps: ['192.168.1.2']
    });
    assert.equal(outPreserve.remoteCleared, true);
    assert.equal(isBeaconTrusted('192.168.1.2'), false, 'a removed beacon is no longer confirmed');
    assert.equal(outPreserve.snapshotRestored, false);
    assert.equal(outPreserve.gatewayRemoved, true);
    assert.equal(lastLeave()?.restore_snapshot, false);
  } finally {
    await logout().catch(() => {});
    resetAllBeaconSessions();
    router.restore();
  }
});

test('Navigation maps Config Health inside Diagnostics & Logs without adding a Config Drift tab', () => {
  const diagTabs = HUBS['diagnostics-logs'].tabs.map((t) => t.id);
  assert.deepEqual(diagTabs, ['network-doctor', 'config-health', 'diagnostics', 'system-log']);
  assert.deepEqual(resolveRoute('config-health'), { id: 'diagnostics-logs', tab: 'config-health' });
});

test('readGatewayMainWifiProfile tracks per-band SSIDs and sync_wifi deletes removed LAN SSIDs without band bleeding', async () => {
  const gwWireless: Record<string, MockUciSection> = {
    radio0: { '.type': 'wifi-device', band: '5g', country: 'IN' },
    radio1: { '.type': 'wifi-device', band: '2g', country: 'IN' },
    default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Mest_Test', encryption: 'sae-mixed', key: 'StrongPass12!', ieee80211r: '1' },
    default_radio1: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: '2.4Ghz Wifi', encryption: 'sae-mixed', key: 'StrongPass12!', ieee80211r: '1' },
    guest_radio1: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'guest', ssid: 'GuestNet', encryption: 'none' }
  };

  const router = createMockRouter({
    uci: { wireless: gwWireless },
    handlers: {
      'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'flux' })
    }
  });
  try {
    const profile = await readGatewayMainWifiProfile();
    assert.equal(profile.country, 'IN');
    assert.deepEqual(
      profile.ssids.map((s) => `${s.band}:${s.ssid}`).sort(),
      ['2g:2.4Ghz Wifi', '5g:Mest_Test']
    );
  } finally {
    router.restore();
  }

  // Now simulate Gateway deleting the 2.4 GHz SSID and syncing to an Adopted AP (.2) that previously had both
  delete gwWireless.default_radio1;
  const beaconWireless = mockCall('flux.ap', 'call', {
    ip: '192.168.1.2',
    body: { id: 1, method: 'call', params: ['mockbeacon_192_168_1_2', 'uci', 'get', { config: 'wireless' }] }
  }) as ApRelayReply;
  const beforeVals = beaconWireless?.response?.result?.[1]?.values ?? {};
  const snapshotBefore = structuredClone(beforeVals);
  // Seed dual-band radios + separate 2.4GHz and 5GHz LAN sections + Guest section on the mock beacon
  beforeVals.radio1 = { '.type': 'wifi-device', band: '2g', channel: '6', htmode: 'HE20', country: 'IN' };
  beforeVals.default_radio0 = { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Mest_Test', encryption: 'sae-mixed', key: 'StrongPass12!', ieee80211r: '1' };
  beforeVals.default_radio1 = { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: '2.4Ghz Wifi', encryption: 'sae-mixed', key: 'StrongPass12!', ieee80211r: '1' };
  beforeVals.guest_radio1 = { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'guest', ssid: 'BeaconGuest', encryption: 'none' };

  const syncRouter = createMockRouter({
    uci: { wireless: gwWireless },
    handlers: {
      'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'flux' }),
      'flux.mesh.nodes': (p) => mockCall('flux.mesh', 'nodes', p),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p) => mockCall('flux.ap', 'call', p)
    }
  });
  resetAllBeaconSessions();
  try {
    await signInBeacon('192.168.1.2', 'root', 'secret');
    const out = await syncSingleAdoptedBeacon('192.168.1.2');
    assert.equal(out.ok, true);

    const afterCall = mockCall('flux.ap', 'call', {
      ip: '192.168.1.2',
      body: { id: 2, method: 'call', params: ['mockbeacon_192_168_1_2', 'uci', 'get', { config: 'wireless' }] }
    }) as ApRelayReply;
    const afterVals = afterCall?.response?.result?.[1]?.values ?? {};
    // 5 GHz SSID kept on radio0 only; deleted 2.4 GHz LAN SSID removed completely; Guest untouched
    assert.equal(afterVals.default_radio0?.ssid, 'Mest_Test');
    assert.equal(afterVals.default_radio0?.device, 'radio0');
    assert.equal(afterVals.default_radio1, undefined);
    assert.equal(afterVals.guest_radio1?.ssid, 'BeaconGuest');
  } finally {
    for (const k of Object.keys(beforeVals)) delete beforeVals[k];
    Object.assign(beforeVals, snapshotBefore);
    resetAllBeaconSessions();
    syncRouter.restore();
  }

  // Test All-band SSID + band inference fallback (e.g. radio lacks option band in UCI, only hwmode/channel set)
  // AND verify stale duplicate DualNet sections on both radios are cleaned up to exactly 1 per band.
  const gwNoBandOpt: Record<string, MockUciSection> = {
    radio0: { '.type': 'wifi-device', hwmode: '11a', channel: '36', country: 'IN' },
    radio1: { '.type': 'wifi-device', hwmode: '11g', channel: '6', country: 'IN' },
    default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'DualNet', encryption: 'sae-mixed', key: 'StrongPass12!', ieee80211r: '1' },
    default_radio1: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'DualNet', encryption: 'sae-mixed', key: 'StrongPass12!', ieee80211r: '1' }
  };
  beforeVals.radio0 = { '.type': 'wifi-device', hwmode: '11a', channel: '44', country: 'US' };
  beforeVals.radio1 = { '.type': 'wifi-device', hwmode: '11g', channel: '1', country: 'US' };
  beforeVals.default_radio0 = { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'DualNet', encryption: 'sae-mixed', key: 'StrongPass12!' };
  beforeVals.flux_radio0 = { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'DualNet', encryption: 'sae-mixed', key: 'StrongPass12!' };
  beforeVals.default_radio1 = { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'DualNet', encryption: 'sae-mixed', key: 'StrongPass12!' };
  beforeVals.flux_radio1 = { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'DualNet', encryption: 'sae-mixed', key: 'StrongPass12!' };

  const noBandRouter = createMockRouter({
    uci: { wireless: gwNoBandOpt },
    handlers: {
      'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'flux' }),
      'flux.mesh.nodes': (p) => mockCall('flux.mesh', 'nodes', p),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p) => mockCall('flux.ap', 'call', p),
      'network.wireless.status': () => ({})
    }
  });
  resetAllBeaconSessions();
  try {
    const profile = await readGatewayMainWifiProfile();
    assert.deepEqual(
      profile.ssids.map((s) => `${s.band}:${s.ssid}`).sort(),
      ['2g:DualNet', '5g:DualNet']
    );
    await signInBeacon('192.168.1.2', 'root', 'secret');
    const out = await syncSingleAdoptedBeacon('192.168.1.2');
    assert.equal(out.ok, true);
    const afterCall = mockCall('flux.ap', 'call', {
      ip: '192.168.1.2',
      body: { id: 3, method: 'call', params: ['mockbeacon_192_168_1_2', 'uci', 'get', { config: 'wireless' }] }
    }) as { response?: { result?: [number, { values?: Record<string, MockUciSection> }] } };
    const afterVals = afterCall?.response?.result?.[1]?.values ?? {};
    const lanIfaces = Object.values(afterVals).filter((s) => s?.['.type'] === 'wifi-iface' && s.network === 'lan');
    assert.equal(lanIfaces.filter((s) => s.device === 'radio0').length, 1);
    assert.equal(lanIfaces.filter((s) => s.device === 'radio1').length, 1);

    // Switching Adopted <-> Monitored AP mode via flux.mesh.set_mode updates remote beacon state cleanly
    const toMon = mockCall('flux.ap', 'call', {
      ip: '192.168.1.2',
      body: { id: 4, method: 'call', params: ['mockbeacon_192_168_1_2', 'flux.mesh', 'set_mode', { mode: 'monitor', restore_snapshot: false }] }
    }) as ApRelayReply;
    assert.equal(toMon?.response?.result?.[1]?.ok, true);
    assert.equal(toMon?.response?.result?.[1]?.mode, 'monitor');

    const toAdopt = mockCall('flux.ap', 'call', {
      ip: '192.168.1.2',
      body: { id: 5, method: 'call', params: ['mockbeacon_192_168_1_2', 'flux.mesh', 'set_mode', { mode: 'adopt', payload: { profile_rev: 'revAdopted1', ssids: profile.ssids } }] }
    }) as ApRelayReply;
    assert.equal(toAdopt?.response?.result?.[1]?.ok, true);
    assert.equal(toAdopt?.response?.result?.[1]?.mode, 'adopt');
  } finally {
    for (const k of Object.keys(beforeVals)) delete beforeVals[k];
    Object.assign(beforeVals, snapshotBefore);
    resetAllBeaconSessions();
    noBandRouter.restore();
  }
});

test('dual-steering-daemons applies consistently on Gateway & Adopted AP UI, ignores stopped dawn, and fixes via rc.init', async () => {
  // Active dawn + usteer flags on Gateway AND Adopted AP; disabled dawn clears warning
  for (const role of ['gateway', 'adopt', 'monitor'] as const) {
    const active = auditRouterSnapshot(
      { ip: '192.168.1.2', name: 'ap1', role, usteerPresent: true, dawnPresent: true, dawnActive: true },
      { gatewayIp: '192.168.1.1' }
    );
    const f = active.findings.find((x) => x.ruleId === 'dual-steering-daemons');
    assert.ok(f, `Expected dual-steering-daemons on role=${role}`);
    assert.equal(f!.fixable, true);

    const stopped = auditRouterSnapshot(
      { ip: '192.168.1.2', name: 'ap1', role, usteerPresent: true, dawnPresent: true, dawnActive: false },
      { gatewayIp: '192.168.1.1' }
    );
    assert.equal(stopped.findings.some((x) => x.ruleId === 'dual-steering-daemons'), false);
  }

  // Opening Config Health directly on an Adopted AP's own UI sees role='adopt' and fixes locally via rc.init
  const rcCalls: { name: string; action: string }[] = [];
  let dawnStopped = false;
  const apSelfRouter = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', ipaddr: '192.168.1.2' } }
    },
    handlers: {
      'flux.mesh.status': () => ({ role: 'agent', mode: 'adopt', gateway_ip: '192.168.1.1', profile_rev: 'rev1' }),
      'flux.mesh.nodes': () => ({ nodes: [{ name: 'Gateway', ip: '192.168.1.1', role: 'controller', online: true }] }),
      'flux.mesh.info': () => ({ usteer: true, dawn: true, usteer_active: true, dawn_active: !dawnStopped }),
      'rc.list': () => ({ usteer: { enabled: true, running: true }, dawn: { enabled: !dawnStopped, running: !dawnStopped } }),
      'rc.init': (p: Record<string, unknown>) => {
        rcCalls.push({ name: String(p.name || ''), action: String(p.action || '') });
        if (p.name === 'dawn' && (p.action === 'stop' || p.action === 'disable')) dawnStopped = true;
        return {};
      },
      'luci.getUnixtime': () => ({ result: Math.floor(Date.now() / 1000) }),
      'system.info': () => ({ localtime: Math.floor(Date.now() / 1000) }),
      'system.board': () => ({ hostname: 'adopted-node1', release: { builddate: '1792273538' } })
    }
  });
  try {
    const report = await runFleetConfigAudit();
    assert.equal(report.localIp, '192.168.1.2');
    assert.equal(report.gatewayIp, '192.168.1.1');
    assert.equal(report.routers[0]?.role, 'adopt');
    const dual = report.findings.find((f) => f.ruleId === 'dual-steering-daemons');
    assert.ok(dual, 'Adopted AP UI must surface dual-steering-daemons directly');

    const fixRes = await applyAuditFixes([dual!], { gatewayIp: report.gatewayIp, localIp: report.localIp });
    assert.equal(fixRes.applied, 1);
    assert.equal(fixRes.failed.length, 0);
    assert.ok(rcCalls.some((c) => c.name === 'dawn' && c.action === 'stop'));
    assert.ok(rcCalls.some((c) => c.name === 'dawn' && c.action === 'disable'));

    const rescan = await runFleetConfigAudit();
    assert.equal(rescan.findings.some((f) => f.ruleId === 'dual-steering-daemons'), false);
  } finally {
    apSelfRouter.restore();
  }

  const meshSh = readFileSync(join(process.cwd(), 'openwrt/files-mesh/usr/libexec/rpcd/flux.mesh'), 'utf8');
  assert.match(meshSh, /_daemon_active\(\)/);
  assert.match(meshSh, /json_add_boolean dawn_active/);
});

test('Adopted AP is out of sync when its actual Wi-Fi differs, even with a matching profile_rev', () => {
  const wifi = (ssid: string, country = 'IN') => ({
    radio0: { '.type': 'wifi-device', band: '2g', channel: '1', country },
    radio1: { '.type': 'wifi-device', band: '5g', channel: '36', country },
    a: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid, encryption: 'sae-mixed', key: 'k3y-K3y-k3y', ieee80211r: '1' }
  });
  const gw: RouterRawSnapshot = { ip: '192.168.1.1', name: 'gw', role: 'gateway', profileRev: 'r1', wireless: wifi('Home') };
  const ap = (ssid: string): RouterRawSnapshot => ({
    ip: '192.168.1.2', name: 'ap', role: 'adopt', profileRev: 'r1',
    dhcp: { lan: { '.type': 'dhcp', ignore: '1', ra: 'disabled', dhcpv6: 'disabled' } }, wireless: wifi(ssid)
  });
  const ctx = { gatewayIp: '192.168.1.1', gatewayProfileRev: 'r1', gatewayCountry: 'IN', gatewaySnapshot: gw };
  const ok = auditRouterSnapshot(ap('Home'), ctx);
  assert.equal(ok.outOfSync, false);
  assert.equal(ok.findings.some((f) => f.ruleId === 'adopted-out-of-sync'), false);

  const drifted = auditRouterSnapshot(ap('LocalEdit'), ctx); // renamed locally (LuCI/SSH), stamp unchanged
  assert.equal(drifted.outOfSync, true);
  const f = drifted.findings.find((x) => x.ruleId === 'adopted-out-of-sync');
  assert.ok(f?.fixable);
  assert.match(f!.description, /differs from the Gateway/);
  assert.equal(f!.description.includes('k3y-K3y-k3y'), false);
});

test('country-unset: critical when a 5 GHz radio sits on a world-blocked channel, suggests country from time zone', async () => {
  const { countryFromZone, isWorldBlocked5gChannel } = await import('../src/lib/audit');
  assert.equal(countryFromZone('Asia/Kolkata'), 'IN');
  assert.equal(countryFromZone('Mars/Base'), '');
  assert.equal(isWorldBlocked5gChannel('149'), true);
  assert.equal(isWorldBlocked5gChannel('36'), false);
  assert.equal(isWorldBlocked5gChannel('auto'), false);
  const snap = (ch: string, country?: string): RouterRawSnapshot => ({
    ip: '192.168.1.1', name: 'gw', role: 'gateway',
    system: { s: { '.type': 'system', zonename: 'Asia/Kolkata' } },
    wireless: {
      radio0: { '.type': 'wifi-device', band: '2g', channel: '1', ...(country ? { country } : {}) },
      radio1: { '.type': 'wifi-device', band: '5g', channel: ch, ...(country ? { country } : {}) }
    }
  });
  const blocked = auditRouterSnapshot(snap('149'), { gatewayIp: '192.168.1.1' }).findings.find((f) => f.ruleId === 'country-unset');
  assert.equal(blocked?.severity, 'critical');
  assert.equal(blocked?.defaultOption, 'IN');
  assert.equal(auditRouterSnapshot(snap('36'), { gatewayIp: '192.168.1.1' }).findings.find((f) => f.ruleId === 'country-unset')?.severity, 'warning');
  assert.equal(auditRouterSnapshot(snap('149', 'IN'), { gatewayIp: '192.168.1.1' }).findings.some((f) => f.ruleId === 'country-unset'), false);
  // An Adopted AP whose Gateway has a country is covered by country-mismatch instead (no duplicate finding).
  const ap = { ...snap('149'), ip: '192.168.1.2', role: 'adopt' as const };
  assert.equal(auditRouterSnapshot(ap, { gatewayIp: '192.168.1.1', gatewayCountry: 'IN' }).findings.some((f) => f.ruleId === 'country-unset'), false);
});

test('removal trusts the beacon\'s own status when a restore cut the leave reply (hardware: reply lost mid-reload)', async () => {
  const replies = ['agent', 'agent', 'standalone'];
  const fake = { call: async () => { const r = replies.shift(); if (!r) throw new Error('down'); return { role: r }; } } as unknown as BeaconClient;
  assert.equal(await waitForStandalone(fake, 1_000, 1), true);
  const stuck = { call: async () => ({ role: 'agent' }) } as unknown as BeaconClient;
  assert.equal(await waitForStandalone(stuck, 5, 1), false);
  const down = { call: async () => { throw new Error('unreachable'); } } as unknown as BeaconClient;
  assert.equal(await waitForStandalone(down, 5, 1), false);
});

test('HW-6 Remove modal: needs-sign-in opens the sign-in window and comes back, drop-only is explicit and skips the restore', () => {
  const m = readFileSync(join(process.cwd(), 'src/components/beacons/BeaconsRemoveModal.svelte'), 'utf8');
  assert.match(m, /if \(res\.needsSignIn\) \{[\s\S]*?signInToAp\([^\n]*openRemoveModal\(target\)/);
  assert.match(m, /dropOnly: removeDropOnly/);
  assert.match(m, /restoreSnapshot: removeRestoreSnapshot && !removeDropOnly/);
  assert.match(m, /online: removeTarget\.online/);
  assert.match(m, /removeSignedIn = isAgent \|\| !n\.ip \|\| getBeaconAuthState\(n\.ip\)\.authenticated/);
});
