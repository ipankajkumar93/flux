// Overview live WAN graph maths split out in U-R5y.
import test from 'node:test';
import assert from 'node:assert/strict';
import { backoffMs, ratesBetween, wanGraphAria } from '../src/lib/wanSpeedGraphView';

test('rates from two readings; resets and short gaps only re-baseline', () => {
  const prev = { rx: 1_000_000, tx: 0, ts: 0 };
  assert.deepEqual(ratesBetween(prev, { rxBytes: 1_250_000, txBytes: 125_000 }, 1000), { down: 2, up: 1 });
  assert.equal(ratesBetween(prev, { rxBytes: 1_250_000, txBytes: 0 }, 300), null, 'gap under 0.35 s');
  assert.equal(ratesBetween(prev, { rxBytes: 10, txBytes: 0 }, 1000), null, 'counter reset');
});

test('back-off doubles per failure up to the cap', () => {
  assert.equal(backoffMs(0, 1000, 15_000), 1000);
  assert.equal(backoffMs(1, 1000, 15_000), 2000);
  assert.equal(backoffMs(3, 1000, 15_000), 8000);
  assert.equal(backoffMs(10, 1000, 15_000), 15_000);
});

test('aria label', () => {
  assert.equal(wanGraphAria(null, null, 0), 'WAN throughput graph, collecting data');
  assert.equal(
    wanGraphAria(12.34, null, 50),
    'WAN throughput, last 60 seconds: download 12.3 Mbps, upload 0.0 Mbps, peak download 50.0 Mbps'
  );
});
