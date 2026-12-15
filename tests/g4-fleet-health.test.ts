import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyFleetUpdates, checkForUpdate } from '../src/lib/update';
import { resetAllBeaconSessions, signInAllBeacons } from '../src/lib/beaconSession';
import { configureBeaconTimeAndCountry } from '../src/lib/timeSync';
import { isPhysicalPortCandidate, getHardwareTelemetry } from '../src/lib/net';
import { removeBeaconFromNetwork } from '../src/lib/meshSync';
import { fixChangeSummary, applyAuditFixes, type AuditFinding } from '../src/lib/audit';
import { runDoctor } from '../src/lib/doctor';
import { mockCall } from '../src/lib/mockUbus';
import type { UbusClient } from '../src/lib/ubus';
import { createMockRouter } from './helpers/mockRouter';
import { readSource } from './helpers/source';

const src = (p: string) => readSource(p);

test('C-75 update: a file.exec reply without a numeric code is not a success', async () => {
  const client = {
    call: async (obj: string, method: string, params: Record<string, unknown>) => {
      if (obj === 'file' && method === 'exec') {
        const p = params.params as string[];
        if (p[0] === 'list' && (p.includes('--installed') || p.includes('-I')))
          return { code: 0, stdout: 'flux-0.1.0-r1 noarch {flux} (GPL) [installed]\n' };
        return {}; // no code: must not read as exit 0
      }
      if (obj === 'file' && method === 'read') return { data: 'https://example.org/flux/packages.adb\n' };
      return {};
    }
  };
  const c = await checkForUpdate(client as unknown as UbusClient);
  assert.ok(c.problem, 'a codeless refresh must be reported as a problem, not "up to date"');
});

test('C-77 timeSync: a failed system read aborts before anything is written', async () => {
  const writes: string[] = [];
  const client = {
    call: async (obj: string, method: string) => {
      if (obj === 'uci' && method === 'changes') return { changes: {} };
      if (obj === 'uci' && method === 'get') throw new Error('rpc down');
      return {};
    },
    uciSet: async () => {
      writes.push('set');
    },
    uciDelete: async () => {
      writes.push('del');
    }
  };
  await assert.rejects(
    configureBeaconTimeAndCountry(
      { gatewayIp: '10.0.0.1', applyTimezone: false, applyCountry: false },
      client as unknown as UbusClient
    ),
    /Could not read the system settings/
  );
  assert.deepEqual(writes, []);
});

test('C-56 timeSync: a failed wireless read aborts instead of treating radios as absent', async () => {
  const writes: string[] = [];
  const client = {
    call: async (obj: string, method: string, params: Record<string, unknown>) => {
      if (obj === 'uci' && method === 'changes') return { changes: {} };
      if (obj === 'uci' && method === 'get' && params.config === 'system')
        return { values: { ntp: { '.type': 'timeserver', server: ['a.example'] } } };
      if (obj === 'uci' && method === 'get') throw new Error('rpc down');
      return {};
    },
    uciSet: async () => {
      writes.push('set');
    },
    uciDelete: async () => {
      writes.push('del');
    }
  };
  await assert.rejects(
    configureBeaconTimeAndCountry(
      { gatewayIp: '10.0.0.1', applyTimezone: false, applyCountry: true, country: 'DE' },
      client as unknown as UbusClient
    ),
    /Could not read the Wi-Fi settings/
  );
  assert.deepEqual(writes, []);
});

test('C-56 ApDetailPage: sync aborts without the Gateway profile; self-update checks problem/feed first', () => {
  const s = src('src/components/ApDetailPage.svelte');
  assert.match(s, /if \(!gw\) throw new Error\('Could not read the Gateway Wi-Fi settings/);
  const upd = s.slice(s.indexOf('async function doBeaconSelfUpdate'));
  assert.ok(upd.indexOf('fresh.problem') > 0 && upd.indexOf('fresh.problem') < upd.indexOf('already up to date'));
  assert.ok(upd.indexOf('fresh.feed === false') < upd.indexOf('already up to date'));
});

test('C-51 net: ports are not decided by name alone (port1/swp1 count, wlan/br do not)', () => {
  const eth = { type: 'Network device', carrier: true, macaddr: 'aa:bb:cc:dd:ee:01' };
  assert.equal(isPhysicalPortCandidate('lan1', {}), true);
  assert.equal(isPhysicalPortCandidate('port1', eth), true);
  assert.equal(isPhysicalPortCandidate('swp1', eth), true);
  assert.equal(isPhysicalPortCandidate('wlan0', eth), false);
  assert.equal(
    isPhysicalPortCandidate('br-lan', { type: 'bridge', carrier: true, macaddr: 'aa:bb:cc:dd:ee:01' }),
    false
  );
  assert.equal(isPhysicalPortCandidate('foo', { type: 'Network device' }), false);
});

test('C-51 net: a failed network.device read throws instead of an empty port list', async () => {
  const router = createMockRouter({
    handlers: {
      'network.device.status': () => {
        throw new Error('boom');
      },
      'file.read': () => ({ data: '1' })
    }
  });
  try {
    await assert.rejects(getHardwareTelemetry());
  } finally {
    router.restore();
  }
});

test('C-59 meshSync: removal reports failure when the Gateway could not drop the node', async () => {
  const router = createMockRouter({
    handlers: {
      'flux.mesh.remove_node': () => {
        throw new Error('nope');
      }
    }
  });
  resetAllBeaconSessions();
  try {
    const res = await removeBeaconFromNetwork({ ip: '192.168.1.99', name: 'office', verifyLeaveMs: 0 });
    assert.equal(res.gatewayRemoved, false);
    assert.match(res.message, /Could not remove|could not be removed/);
    assert.doesNotMatch(res.message, /^Removed|^Dropped/);
  } finally {
    router.restore();
  }
  assert.match(
    src('src/screens/Beacons.svelte'),
    /res\.gatewayRemoved \? \(res\.remoteCleared \? 'success' : 'info'\) : 'error'/
  );
});

test('C-57 audit: fix summary names the consequence; apply failures are not double counted', async () => {
  const f = {
    id: 'gw:guest-iot-lan-leak:x',
    ruleId: 'guest-iot-lan-leak',
    title: 'Leak',
    description: 'd',
    fixLabel: 'Remove rule'
  } as AuditFinding;
  assert.match(fixChangeSummary(f), /Deletes the firewall rule/);

  const mk = (id: string, ruleId: string): AuditFinding => ({
    id,
    ruleId,
    routerIp: '192.168.1.1',
    routerName: 'gw',
    routerRole: 'gateway',
    severity: 'warning',
    category: 'misconfig',
    title: id,
    description: '',
    fixable: true,
    meta: { section: 'cfg1' }
  });
  const router = createMockRouter({
    uci: { wireless: { radio0: { '.type': 'wifi-device', country: 'DE' } }, firewall: { cfg1: { '.type': 'rule' } } },
    handlers: {
      'uci.apply': () => {
        throw new Error('apply broke');
      }
    }
  });
  try {
    // country-unset with an invalid choice fails while staging; the other fix fails at apply.
    const bad = mk('gw:country-unset:a', 'country-unset');
    const good = mk('gw:wan-open-input:b', 'wan-open-input');
    const res = await applyAuditFixes([bad, good], { gatewayIp: '192.168.1.1', choices: { [bad.id]: 'zz9' } });
    const ids = res.failed.map((x) => x.findingId);
    assert.equal(new Set(ids).size, ids.length, `double counted: ${ids.join(',')}`);
  } finally {
    router.restore();
  }
});

test('C-57 ConfigHealth: Fix all / Fix selected go through a confirmation; failures listed per finding', () => {
  const s = src('src/screens/ConfigHealth.svelte');
  assert.match(s, /fixPlan = allToRun/);
  assert.match(s, /fixPlan = \[\.\.\.selectedList\]/);
  assert.match(s, /fixFailures/);
});

test('C-58 NetworkMap: the light poll is single-flight and drops stale results', () => {
  const s = src('src/screens/NetworkMap.svelte');
  assert.match(s, /if \(lightRefreshing \|\| refreshing \|\| !mounted\) return;/);
  assert.match(s, /seq !== refreshSeq/);
  assert.match(s, /clearTimeout\(firstPollTimer\)/);
});

test('C-58 fleet: a beacon whose whole client batch failed is marked unreachable, not "0 clients"', () => {
  assert.match(src('src/lib/fleet.ts'), /batch\.every\(\(r\) => !r\?\.ok\)\) throw/);
});

test('C-60 doctor: a run with a different lookup option is not shared with the in-flight one', async () => {
  const router = createMockRouter({});
  try {
    // Compare the raw promises (a .catch() wrapper is always a new promise and proves nothing).
    const a = runDoctor(0, { allowPublicIpLookup: false });
    const a2 = runDoctor(0, { allowPublicIpLookup: false });
    const b = runDoctor(0, { allowPublicIpLookup: true });
    assert.equal(a, a2, 'same option: one shared run');
    assert.notEqual(a, b, 'different option: its own run, so the lookup choice is honoured');
    await Promise.allSettled([a, b]);
  } finally {
    router.restore();
  }
});

async function fleetRun(overrideHold: boolean) {
  const execOrder: string[] = [];
  const router = createMockRouter({
    handlers: {
      'flux.mesh.nodes': (p) => mockCall('flux.mesh', 'nodes', p),
      'flux.ap.probe': (p) => mockCall('flux.ap', 'probe', p),
      'flux.ap.call': (p) => {
        const items = (Array.isArray(p.body) ? p.body : [p.body]) as { params?: unknown[] }[];
        for (const item of items) {
          const tuple = item?.params;
          if (
            Array.isArray(tuple) &&
            tuple[1] === 'file' &&
            tuple[2] === 'exec' &&
            ((tuple[3] as { params?: string[] } | undefined)?.params ?? []).includes('--upgrade')
          ) {
            execOrder.push('beacon');
            throw new Error('lost contact'); // the upgrade never applies
          }
        }
        return mockCall('flux.ap', 'call', p);
      },
      'file.read': (p) => mockCall('file', 'read', p),
      'file.stat': (p) => mockCall('file', 'stat', p),
      'file.exec': (p) => {
        if (
          String(p.command || '') === 'apk' &&
          (Array.isArray(p.params) ? p.params.map(String) : []).includes('--upgrade')
        )
          execOrder.push('gateway');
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
    await signInAllBeacons(['192.168.1.2'], 'root', 'secret');
    const res = await applyFleetUpdates(
      [
        { ip: '192.168.1.1', name: 'flux-demo', role: 'gateway' },
        { ip: '192.168.1.2', name: 'office-beacon', role: 'adopt' }
      ],
      () => {},
      { backOnlineMs: 1, overrideHold }
    );
    return { res, execOrder };
  } finally {
    resetAllBeaconSessions();
    localStorage.removeItem('flux-fleet-updates-v1');
    localStorage.removeItem('flux-update-check-v1');
    router.restore();
  }
}

test(
  'C-55 update: the Gateway update is held when a beacon update was attempted and failed, unless overridden',
  { timeout: 120_000 },
  async () => {
    const held = await fleetRun(false);
    assert.ok(held.execOrder.includes('beacon'), JSON.stringify(held.execOrder));
    assert.equal(held.execOrder.includes('gateway'), false, 'Gateway must not update after a failed beacon update');
    assert.equal(held.res.gatewayUpdated, false);
    assert.match(held.res.gatewayError || '', /failed on office-beacon/);

    const forced = await fleetRun(true);
    assert.ok(forced.execOrder.includes('gateway'), 'explicit override lets the Gateway update');
  }
);

// Lead follow-up (C-55): Software offers "Update Gateway anyway" only after a held Gateway, Gateway-only.
test('C-55 Software screen offers a Gateway-only override after a held update', () => {
  const sw = readFileSync('src/screens/Software.svelte', 'utf8');
  assert.match(sw, /\{ overrideHold \}/);
  assert.match(sw, /confirmTargets = \[heldGateway\]/);
  assert.match(sw, /Update Gateway anyway/);
  assert.match(sw, /onConfirm=\{\(\) => executeFleetUpdate\(\)\}/, 'the click event must not become overrideHold');
});
