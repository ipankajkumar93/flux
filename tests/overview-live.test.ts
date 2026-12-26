// Overview live WAN graph + auto-refresh indicators.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readSource, untr } from './helpers/source';
import { getDeviceCounters } from '../src/lib/net';
import { mockCall } from '../src/lib/mockUbus';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const read = (p: string) => untr(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

/** One device from the demo mock's `network.device status`. */
type DevStatus = { up?: boolean; statistics: { rx_bytes: number; tx_bytes: number } } & Record<string, unknown>;

test('getDeviceCounters reads ONE device via network.device status {name}', async () => {
  const router = createMockRouter({
    handlers: {
      'network.device.status': (p) =>
        p.name === 'eth1' ? { up: true, statistics: { rx_bytes: 1000, tx_bytes: 500 } } : ubusError(4)
    }
  });
  try {
    assert.deepEqual(await getDeviceCounters('eth1'), { rxBytes: 1000, txBytes: 500 });
    assert.deepEqual(router.calls.at(-1)?.params, { name: 'eth1' });
    assert.equal(await getDeviceCounters(''), null, 'no device -> no call');
    await assert.rejects(() => getDeviceCounters('nope'));
  } finally {
    router.restore();
  }
});

test('mock network.device.status honours {name} and its counters advance with time, not call count', async () => {
  const one = mockCall('network.device', 'status', { name: 'eth1' }) as DevStatus;
  assert.ok(one.statistics && typeof one.statistics.rx_bytes === 'number');
  assert.throws(() => mockCall('network.device', 'status', { name: 'does-not-exist' }));
  const all = mockCall('network.device', 'status', {}) as Record<string, DevStatus>;
  assert.ok(all.eth1 && all['br-lan']);
  // Hammering the call must not inflate the byte count (rates stay independent of poll frequency).
  const a = (mockCall('network.device', 'status', { name: 'eth1' }) as DevStatus).statistics.rx_bytes;
  for (let i = 0; i < 200; i++) mockCall('network.device', 'status', { name: 'eth1' });
  const b = (mockCall('network.device', 'status', { name: 'eth1' }) as DevStatus).statistics.rx_bytes;
  assert.ok(b - a < 5_000_000, `counter jumped ${b - a} bytes in a burst of calls`);
});

test('WanSpeedGraph is built so it cannot hang the tab', () => {
  const src = read('src/components/WanSpeedGraph.svelte');
  assert.doesNotMatch(src, /setInterval\(/, 'self-rescheduling timeout, never overlapping intervals');
  assert.match(src, /if \(inFlight \|\| !activeDevice\)/, 'in-flight guard');
  assert.match(src, /document\.hidden/, 'pauses while the tab is hidden');
  assert.match(src, /MAX_BACKOFF_MS/, 'backs off on router errors');
  assert.match(src, /getDeviceCounters\(dev\)/, 'single-device reads only');
  assert.match(src, /\.wsg \{[\s\S]*?height: 92px;[\s\S]*?contain: strict;/, 'fixed-height, contained box');
  assert.match(src, /canvas \{[\s\S]*?position: absolute;/, 'canvas out of flow (no resize feedback)');
  assert.match(src, /ro\.observe\(box\)/, 'observes the box, not the canvas');
  assert.match(src, /if \(drawRaf \|\| typeof requestAnimationFrame === 'undefined'\) return;/, 'draws coalesced');
  assert.match(src, /onDestroy\([\s\S]*clearTimeout\(sampleTimer\)[\s\S]*ro\?\.disconnect\(\)[\s\S]*cancelAnimationFrame/, 'full cleanup');
  assert.match(src, /dispDown\.slice\(\)/, 'tween does not alias the arrays it mutates');
});

test('Overview Speed card: graph + live numbers + badge, and no per-refresh full device dump', () => {
  const src = readSource('src/screens/NetworkMap.svelte');
  assert.match(src, /<WanSpeedGraph\s+device=\{wan\?\.up \? \(?wan\?\.device \|\| ''\)? : ''\}\s+bind:down=\{wanDownMbps\}\s+bind:up=\{wanUpMbps\}/);
  assert.match(src, /<AutoRefreshBadge intervalMs=\{WAN_SAMPLE_MS\} prefix="Live"/);
  assert.match(src, /wanDownMbps != null \? wanDownMbps\.toFixed\(1\)/, 'download number kept');
  assert.match(src, /wanUpMbps != null \? wanUpMbps\.toFixed\(1\)/, 'upload number kept');
  assert.doesNotMatch(src, /getDevices\(/, 'the 5 s refresh no longer dumps every device');
  assert.doesNotMatch(src, /updateWanRate/);
});

test('auto-refresh indicators: Mesh card, Software update check, Live Monitor timestamp', () => {
  const mesh = read('public/plugins/mesh/mesh.js');
  assert.match(mesh, /class="ar-pill active mx-ar"/);
  assert.match(mesh, /Auto · \$\{countdownText\(\)\}/);
  assert.match(mesh, /void render\(true, true\);/, 'background refresh is quiet');
  assert.match(mesh, /if \(!background\) setHTML\(loading\(/, 'no loading placeholder on background refresh');
  assert.match(mesh, /if \(isInteracting\(\)\) return;/, 'skips while the user is interacting');
  assert.equal(JSON.parse(read('public/plugins/index.json')).v, 14, 'plugin cache-buster bumped');
  assert.match(read('src/components/software/FluxUpdatePanel.svelte'), /<AutoRefreshBadge\s+prefix="Auto-check"\s+intervalMs=\{AUTO_UPDATE_INTERVAL_MS\}/);
  assert.match(readSource('src/screens/TrafficMonitor.svelte'), /lastSampleAt = Date\.now\(\);/);
});

test('auto-refresh badges count down from their interval to 0 and restart on each refresh', async () => {
  const { formatCountdown, remainingMs } = await import('../src/lib/countdown');
  assert.equal(remainingMs(1000, 30_000, 1000), 30_000);
  assert.equal(remainingMs(1000, 30_000, 25_500), 5_500);
  assert.equal(remainingMs(1000, 30_000, 99_000), 0, 'never negative');
  assert.equal(remainingMs(0, 30_000, 5), 0, 'no refresh yet');
  assert.equal(formatCountdown(5_500), '6s');
  assert.equal(formatCountdown(0), '0s');
  assert.equal(formatCountdown(60_000), '60s', 'a minute is shown as 60s, not 1m 00s');
  assert.equal(formatCountdown(65_000), '1m 05s');
  assert.equal(formatCountdown(12 * 3600_000 - 60_000), '11h 59m');
  const badge = read('src/components/AutoRefreshBadge.svelte');
  assert.match(badge, /intervalMs = 0,/);
  // Every screen badge passes an interval (shared with its timer), so it counts down.
  for (const f of ['Beacons', 'Devices', 'NetworkMap', 'SystemLog', 'Software', 'TrafficMonitor']) {
    const src = readSource(`src/screens/${f}.svelte`);
    for (const m of src.matchAll(/<AutoRefreshBadge\s([\s\S]*?)\/>/g)) {
      if (/prefix="Code rotates"/.test(m[1])) continue; // shows its own countdown label
      assert.match(m[1], /intervalMs=\{[^}]*\b[A-Z][A-Z_]{2,}\b[^}]*\}/, `${f}: badge uses a named interval constant`);
    }
  }
  assert.match(read('public/plugins/mesh/mesh.js'), /countdownText\(\)/);
});
