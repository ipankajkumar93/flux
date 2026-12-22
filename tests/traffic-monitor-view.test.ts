// Live Monitor maths split out in U-R5s: rates from byte counters, history, top rows, chart scale, hover.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRAFFIC_SAMPLES,
  chartMax,
  fmtRate,
  hoverIndexAt,
  hoverText,
  sampleRates,
  topRows,
  zeros,
  type Counters,
  type TrafficHistory
} from '../src/lib/trafficMonitorView';

test('fmtRate picks Kbps, Mbps or Gbps', () => {
  assert.deepEqual(fmtRate(0), { val: '0.0', unit: 'Mbps' });
  assert.deepEqual(fmtRate(0.25), { val: '250', unit: 'Kbps' });
  assert.deepEqual(fmtRate(12.34), { val: '12.3', unit: 'Mbps' });
  assert.deepEqual(fmtRate(1500), { val: '1.50', unit: 'Gbps' });
});

test('first poll: no rate, history untouched; second poll: Mbps from the byte delta', () => {
  const history = new Map<string, TrafficHistory>();
  const first = sampleRates([{ name: 'wan', rxBytes: 1_000_000, txBytes: 0 }], new Map(), 0, history);
  assert.deepEqual(first.table, [{ name: 'wan', down: 0, up: 0, total: 1_000_000 }]);
  assert.deepEqual(history.get('wan'), { down: zeros(), up: zeros(), peak: 0 });
  const second = sampleRates([{ name: 'wan', rxBytes: 1_250_000, txBytes: 125_000 }], first.next, 1, history);
  assert.equal(second.table[0]!.down, 2); // 250 kB in 1 s = 2 Mbps
  assert.equal(second.table[0]!.up, 1);
  const h = history.get('wan')!;
  assert.equal(h.down.length, TRAFFIC_SAMPLES);
  assert.equal(h.down[TRAFFIC_SAMPLES - 1], 2);
  assert.equal(h.peak, 2);
});

test('a counter reset never gives a negative rate', () => {
  const prev: Counters = new Map([['lan', { rx: 5_000_000, tx: 5_000_000 }]]);
  const { table } = sampleRates([{ name: 'lan', rxBytes: 10, txBytes: 10 }], prev, 1, new Map());
  assert.equal(table[0]!.down, 0);
  assert.equal(table[0]!.up, 0);
});

test('topRows keeps the ten busiest interfaces that moved bytes', () => {
  const table = Array.from({ length: 12 }, (_, i) => ({ name: `if${i}`, down: 0, up: 0, total: i }));
  const top = topRows(table);
  assert.equal(top.length, 10);
  assert.equal(top[0]!.name, 'if11');
  assert.ok(!top.some((r) => r.total === 0));
});

test('chart scale, hover index and hover text', () => {
  assert.equal(chartMax([0], [0]), 1);
  assert.equal(chartMax([3.2], [0]), 4);
  assert.equal(chartMax([12], [7]), 15);
  assert.equal(hoverIndexAt(52, 0, 864, 52, 12), 0);
  assert.equal(hoverIndexAt(10_000, 0, 864, 52, 12), TRAFFIC_SAMPLES - 1);
  const d = zeros();
  d[59] = 2;
  assert.equal(hoverText(59, d, zeros()), '-0s  ↓ 2.0 Mbps  ↑ 0.0 Mbps');
});
