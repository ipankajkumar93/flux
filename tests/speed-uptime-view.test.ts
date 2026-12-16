// Speed & Uptime logic split out in U-R5j: Auto engine choice, server checks before a test, the history
// chart, labels and the automated speed test toggle.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { MonitorSnapshot, SpeedTestResult } from '../src/lib/monitor';
import {
  autoEngineLabel,
  barPct,
  chartPeak,
  chartRuns,
  dnsServerWarn,
  effectiveEngine,
  fmtTs,
  hasAnySpeedTool,
  probeMessage,
  speedCronToggle,
  speedPreflight,
  speedText,
  toolsLabel
} from '../src/lib/speedUptimeView';

const tools = (over: Partial<MonitorSnapshot['tools']> = {}) => ({
  netperf: false,
  iperf3: false,
  cli: false,
  http: false,
  ping: true,
  ...over
});
const snap = (t = tools(), preferredBackend: MonitorSnapshot['preferredBackend'] = null) =>
  ({ tools: t, preferredBackend }) as MonitorSnapshot;

test('Auto resolves to HTTPS, then netperf, then iperf3, then the router preference', () => {
  assert.equal(effectiveEngine('auto', snap(tools({ http: true, netperf: true }))), 'http');
  assert.equal(effectiveEngine('auto', snap(tools({ netperf: true, iperf3: true }))), 'netperf');
  assert.equal(effectiveEngine('auto', snap(tools({ iperf3: true }))), 'iperf3');
  assert.equal(effectiveEngine('auto', snap(tools(), 'cli')), 'cli');
  assert.equal(effectiveEngine('auto', null), 'http');
  assert.equal(effectiveEngine('iperf3', snap(tools({ http: true }))), 'iperf3', 'an explicit choice is kept');
  assert.equal(hasAnySpeedTool(snap(tools({ cli: true }))), true);
  assert.equal(hasAnySpeedTool(snap()), false);
  assert.equal(hasAnySpeedTool(null), false);
});

test('a DNS-only server is refused for netperf/iperf3; iperf3 needs a server', () => {
  assert.equal(dnsServerWarn('netperf', ' 1.1.1.1 '), true);
  assert.equal(dnsServerWarn('http', '1.1.1.1'), false);
  assert.equal(dnsServerWarn('iperf3', ''), false);
  assert.match(speedPreflight('iperf3', ' '), /^Enter an iperf3 server/);
  assert.match(speedPreflight('netperf', '8.8.8.8'), /8\.8\.8\.8 is a DNS\/ping IP and does not run netperf/);
  assert.equal(speedPreflight('netperf', ''), '', 'blank netperf server = auto mirrors');
  assert.equal(speedPreflight('http', '1.1.1.1'), '');
  assert.equal(speedPreflight('iperf3', 'ping.online.net:5201'), '');
});

test('chart: last 14 runs oldest first, peak at least 20, bars at least 6 %', () => {
  const runs = Array.from(
    { length: 16 },
    (_, i) =>
      ({
        ts: 100 - i,
        downMbps: i,
        upMbps: 1,
        pingMs: 1,
        loadedPingMs: 0,
        backend: 'http',
        server: ''
      }) as SpeedTestResult
  );
  const c = chartRuns(runs);
  assert.equal(c.length, 14);
  assert.equal(c[0]!.ts, 87);
  assert.equal(c[13]!.ts, 100);
  assert.equal(chartPeak(c), 20);
  assert.equal(chartPeak([{ ...c[0]!, downMbps: 300 }]), 300);
  assert.equal(barPct(0, 20), 6);
  assert.equal(barPct(10, 20), 50);
  assert.equal(chartPeak([]), 20);
});

test('labels', () => {
  assert.equal(toolsLabel(tools({ http: true, netperf: true })), 'Cloudflare HTTPS + netperf');
  assert.equal(toolsLabel(tools({ http: true, iperf3: true })), 'Cloudflare HTTPS + iperf3');
  assert.equal(toolsLabel(tools({ http: true })), 'Cloudflare HTTPS ready');
  assert.equal(toolsLabel(tools({ iperf3: true })), 'iperf3 ready');
  assert.equal(toolsLabel(tools()), 'Tool needed');
  assert.equal(autoEngineLabel(tools({ http: true })), 'Cloudflare HTTPS · Recommended');
  assert.equal(autoEngineLabel(tools({ netperf: true })), 'speedtest-netperf');
  assert.equal(fmtTs(0), '—');
  assert.equal(speedText({ downMbps: 93.456, upMbps: 9 }), 'Speed test: ↓ 93.5 Mbps · ↑ 9.0 Mbps');
  assert.equal(probeMessage({ reachable: true, target: '1.1.1.1', latencyMs: 12.34 }), 'Reachable (1.1.1.1 · 12.3 ms)');
  assert.equal(probeMessage({ reachable: true, target: '1.1.1.1', latencyMs: null }), 'Reachable (1.1.1.1)');
  assert.equal(probeMessage({ reachable: false, target: '1.1.1.1' }), 'Unreachable (1.1.1.1)');
});

test('automated speed test toggle remembers the last schedule', () => {
  assert.deepEqual(speedCronToggle('weekly', false, 'daily'), { speedCron: 'off', last: 'weekly' });
  assert.deepEqual(speedCronToggle('off', true, 'weekly'), { speedCron: 'weekly', last: 'weekly' });
  assert.deepEqual(speedCronToggle('off', false, 'hourly'), { speedCron: 'off', last: 'hourly' });
});
