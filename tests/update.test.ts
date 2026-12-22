import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFleetUpdates,
  AUTO_UPDATE_INTERVAL_MS,
  compareApkVersions,
  parseApkUpgradable,
  refreshFleetUpdateChecks,
  shouldAutoCheckUpdate
} from '../src/lib/update';
import { resetAllBeaconSessions, signInAllBeacons } from '../src/lib/beaconSession';
import { mockCall } from '../src/lib/mockUbus';
import { createMockRouter } from './helpers/mockRouter';

test('shouldAutoCheckUpdate triggers on missing timestamp and after 12 hours', () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldAutoCheckUpdate(null, now), true);
  assert.equal(shouldAutoCheckUpdate(undefined, now), true);
  assert.equal(shouldAutoCheckUpdate(now - AUTO_UPDATE_INTERVAL_MS + 10_000, now), false);
  assert.equal(shouldAutoCheckUpdate(now - AUTO_UPDATE_INTERVAL_MS, now), true);
});

test('parseApkUpgradable parses Flux package upgrades cleanly', () => {
  const out = [
    'flux-0.1.4-r1 noarch {flux} (GPL-3.0-or-later) [upgradable from: flux-0.1.3-r1]',
    'busybox-1.36.1-r2 aarch64 {busybox} [upgradable from: busybox-1.36.1-r1]'
  ].join('\n');
  assert.deepEqual(parseApkUpgradable(out), [
    { name: 'flux', from: '0.1.3-r1', to: '0.1.4-r1' }
  ]);
});

test('compareApkVersions orders semantic and revision segments cleanly', () => {
  assert.ok(compareApkVersions('0.1.4-r1', '0.1.0-r1') > 0);
  assert.ok(compareApkVersions('0.1.4-r2', '0.1.4-r1') > 0);
  assert.ok(compareApkVersions('0.2.0', '0.1.9-r9') > 0);
  assert.equal(compareApkVersions('0.1.4-r1', '0.1.4-r1'), 0);
  assert.ok(compareApkVersions('0.1.0-r1', '0.1.4-r1') < 0);
});

test('refreshFleetUpdateChecks detects mDNS version hints before sign-in and upgrades Beacons before Gateway', async () => {
  const execOrder: string[] = [];
  const router = createMockRouter({
    handlers: {
      'flux.mesh.nodes': (p) => mockCall('flux.mesh', 'nodes', p),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p) => {
        const items = Array.isArray(p.body) ? p.body : [p.body];
        for (const item of items) {
          const tuple = (item as { params?: unknown } | null | undefined)?.params;
          if (Array.isArray(tuple) && tuple[1] === 'file' && tuple[2] === 'exec') {
            const rpcArgs = tuple[3] as { command?: unknown; params?: unknown } | undefined;
            const cmd = String(rpcArgs?.command || '');
            const args = Array.isArray(rpcArgs?.params) ? rpcArgs.params.map(String) : [];
            if (cmd === 'apk' && args.includes('--upgrade')) {
              execOrder.push(`beacon:${String(p.ip || '')}`);
            }
          }
        }
        return mockCall('flux.ap', 'call', p);
      },
      'file.read': (p) => mockCall('file', 'read', p),
      'file.stat': (p) => mockCall('file', 'stat', p),
      'file.exec': (p) => {
        const cmd = String(p.command || '');
        const args = Array.isArray(p.params) ? p.params.map(String) : [];
        if (cmd === 'apk' && args.includes('--upgrade')) {
          execOrder.push('gateway');
        }
        return mockCall('file', 'exec', p);
      },
      'system.board': (p) => mockCall('system', 'board', p),
      'uci.get': (p) => mockCall('uci', 'get', p)
    }
  });
  resetAllBeaconSessions();
  try {
    localStorage.removeItem('flux-fleet-updates-v1');
    localStorage.removeItem('flux-update-check-v1');

    const boardCalls = 0;
    const origNodesCheck = await refreshFleetUpdateChecks({ forceRefresh: true });
    assert.ok(origNodesCheck.routers.length >= 4);

    // Before signing into beacons: Gateway feed detects 0.1.4-r1 + _flux._tcp version hints flag outdated beacons
    const preAuth = await refreshFleetUpdateChecks({ forceRefresh: true });
    void boardCalls;
    const gwPre = preAuth.routers.find((r) => r.role === 'gateway');
    const adoptPre = preAuth.routers.find((r) => r.ip === '192.168.1.2');
    const monitorPre = preAuth.routers.find((r) => r.ip === '192.168.1.3');
    const currentPre = preAuth.routers.find((r) => r.ip === '192.168.1.5');
    assert.ok(gwPre?.hasUpdate);
    assert.equal(adoptPre?.hasUpdate, true);
    assert.equal(adoptPre?.mdnsHint, true);
    assert.equal(monitorPre?.hasUpdate, true);
    assert.equal(monitorPre?.role, 'monitor');
    assert.equal(currentPre?.hasUpdate, false);

    // Unsigned-in batch cleanly leaves unauthenticated beacon as failed without aborting Gateway/authenticated nodes
    // Sign in office-beacon (adopt) and upstairs-router (monitor) only, leave garage-ap unsigned-in
    await signInAllBeacons(['192.168.1.2', '192.168.1.3'], 'root', 'secret');
    const postAuth = await refreshFleetUpdateChecks({ forceRefresh: true });
    const garage = postAuth.routers.find((r) => r.ip === '192.168.1.4');
    assert.equal(garage?.authenticated, false);

    const res = await applyFleetUpdates([
      { ip: '192.168.1.1', name: 'flux-demo', role: 'gateway' },
      { ip: '192.168.1.2', name: 'office-beacon', role: 'adopt' },
      { ip: '192.168.1.3', name: 'upstairs-router', role: 'monitor' },
      { ip: '192.168.1.4', name: 'garage-ap', role: 'adopt' }
    ]);

    assert.equal(res.beaconSucceeded.length, 2);
    assert.equal(res.beaconFailed.length, 1);
    assert.equal(res.beaconFailed[0].ip, '192.168.1.4');
    assert.equal(res.gatewayUpdated, true);
    // All beacon upgrades MUST execute before the Gateway upgrades
    const gwIdx = execOrder.indexOf('gateway');
    assert.ok(gwIdx > 0, `Expected Gateway upgrade after beacons, got ${JSON.stringify(execOrder)}`);
    assert.ok(execOrder.indexOf('beacon:192.168.1.2') < gwIdx);
    assert.ok(execOrder.indexOf('beacon:192.168.1.3') < gwIdx);
  } finally {
    resetAllBeaconSessions();
    localStorage.removeItem('flux-fleet-updates-v1');
    localStorage.removeItem('flux-update-check-v1');
    router.restore();
  }
});
