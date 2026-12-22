import test from 'node:test';
import assert from 'node:assert/strict';
import { applyFleetUpdates } from '../src/lib/update';
import { resetAllBeaconSessions, signInAllBeacons } from '../src/lib/beaconSession';
import { mockCall } from '../src/lib/mockUbus';
import { createMockRouter } from './helpers/mockRouter';

// Own file: the mock nodes must still be on the old Flux version (update.test.ts upgrades them).
test('applyFleetUpdates holds the Gateway update while an updated node has not come back online', async () => {
  const execOrder: string[] = [];
  const upgraded = new Set<string>();
  const router = createMockRouter({
    handlers: {
      'flux.mesh.nodes': (p) => mockCall('flux.mesh', 'nodes', p),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p) => {
        const ip = String(p.ip || '');
        const items = (Array.isArray(p.body) ? p.body : [p.body]) as Array<{ params?: unknown } | null | undefined>;
        for (const item of items) {
          const tuple = item?.params;
          if (Array.isArray(tuple) && tuple[1] === 'file' && tuple[2] === 'exec' && (tuple[3]?.params ?? []).includes('--upgrade')) {
            execOrder.push(`beacon:${ip}`);
            upgraded.add(ip);
          }
          // office-beacon never answers again after its upgrade
          if (ip === '192.168.1.2' && upgraded.has(ip) && Array.isArray(tuple) && tuple[1] === 'flux.mesh' && tuple[2] === 'status') {
            return { ok: false, error: 'Beacon 192.168.1.2 unreachable' };
          }
        }
        return mockCall('flux.ap', 'call', p);
      },
      'file.read': (p) => mockCall('file', 'read', p),
      'file.stat': (p) => mockCall('file', 'stat', p),
      'file.exec': (p) => {
        if (String(p.command || '') === 'apk' && (Array.isArray(p.params) ? p.params.map(String) : []).includes('--upgrade')) execOrder.push('gateway');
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
    await signInAllBeacons(['192.168.1.2', '192.168.1.3'], 'root', 'secret');
    const res = await applyFleetUpdates(
      [
        { ip: '192.168.1.1', name: 'flux-demo', role: 'gateway' },
        { ip: '192.168.1.2', name: 'office-beacon', role: 'adopt' },
        { ip: '192.168.1.3', name: 'upstairs-router', role: 'monitor' }
      ],
      () => {},
      { backOnlineMs: 1 }
    );
    assert.ok(execOrder.includes('beacon:192.168.1.2'), JSON.stringify(execOrder));
    assert.equal(execOrder.includes('gateway'), false, 'Gateway must not update while a node is still down');
    assert.equal(res.gatewayUpdated, false);
    assert.match(res.gatewayError || '', /waiting for office-beacon to come back online/);
    assert.ok(res.beaconFailed.some((f) => f.ip === '192.168.1.2' && /not come back online/.test(f.error)));
    assert.ok(res.beaconSucceeded.includes('192.168.1.3'));
  } finally {
    resetAllBeaconSessions();
    localStorage.removeItem('flux-fleet-updates-v1');
    localStorage.removeItem('flux-update-check-v1');
    router.restore();
  }
});
