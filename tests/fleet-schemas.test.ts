// U-R3f: fleet/mesh/monitor/repeater libraries read schema-checked replies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { readGatewayMainWifiProfile } from '../src/lib/meshSync';
import { loadMonitorSnapshot, runConnectivityProbe } from '../src/lib/monitor';
import { scan } from '../src/lib/repeater';
import { UbusError, UBUS_MALFORMED } from '../src/lib/ubus';

test('readGatewayMainWifiProfile: a garbled wireless reply fails instead of yielding an empty profile (C-52)', async () => {
  const router = createMockRouter({
    handlers: {
      'flux.mesh.status': () => ({ role: 'controller', mesh_id: 'm1' }),
      'uci.get': () => 'garbage',
      'network.wireless.status': () => ({})
    }
  });
  try {
    await assert.rejects(
      readGatewayMainWifiProfile(),
      (e: unknown) => e instanceof UbusError && e.code === UBUS_MALFORMED
    );
  } finally {
    router.restore();
  }
});

test('loadMonitorSnapshot: an unknown preferred backend reads as null, unknown config values fall back', async () => {
  const router = createMockRouter({
    handlers: {
      'flux.monitor.capabilities': () => ({
        available: true,
        tools: { netperf: 1, ping: true },
        preferredBackend: 'carrier-pigeon',
        config: { speedBackend: 'bogus', speedCron: 'daily', probeIntervalMin: '10', speedCronTime: '25:99' }
      }),
      'flux.monitor.status': () => ({
        events: 'none',
        results: [null],
        job: { running: 0, ts: '17' },
        probeDownSince: 'x'
      }),
      'network.interface.dump': () => ({ interface: [] })
    }
  });
  try {
    const snap = await loadMonitorSnapshot();
    assert.equal(snap.available, true);
    assert.equal(snap.preferredBackend, null);
    assert.equal(snap.tools.netperf, true);
    assert.equal(snap.config.speedBackend, 'auto');
    assert.equal(snap.config.speedCron, 'daily');
    assert.equal(snap.config.probeIntervalMin, 10);
    assert.equal(snap.config.speedCronTime, '04:15');
    assert.deepEqual(snap.events, []);
    assert.deepEqual(snap.results, []);
    assert.equal(snap.job.running, false);
    assert.equal(snap.job.ts, 17);
    assert.equal(snap.probeDownSince, 0);
  } finally {
    router.restore();
  }
});

test('runConnectivityProbe: a non-numeric latency is "unknown" (null), not NaN', async () => {
  const router = createMockRouter({
    handlers: { 'flux.monitor.probe_now': () => ({ reachable: true, target: '1.1.1.1', latencyMs: 'n/a', ts: 100 }) }
  });
  try {
    assert.deepEqual(await runConnectivityProbe(), { reachable: true, target: '1.1.1.1', latencyMs: null, ts: 100 });
  } finally {
    router.restore();
  }
});

test('scan: a malformed scan entry is skipped; the other networks are still listed', async () => {
  const router = createMockRouter({
    uci: { wireless: { radio0: { '.type': 'wifi-device', band: '2g', channel: '6' } } },
    handlers: {
      'network.wireless.status': () => ({}),
      'iwinfo.scan': () => ({
        results: [
          null,
          {
            ssid: 'Cafe',
            bssid: '11:22:33:44:55:66',
            signal: -60,
            encryption: { enabled: true, authentication: ['psk'], wpa: [2] }
          }
        ]
      })
    }
  });
  try {
    const nets = await scan();
    assert.deepEqual(
      nets.map((n) => [n.ssid, n.encryption, n.locked]),
      [['Cafe', 'psk2', true]]
    );
  } finally {
    router.restore();
  }
});
