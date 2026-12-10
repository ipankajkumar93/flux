import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bucketsToRates,
  clearLiveSamples,
  fmtAxis,
  fmtMbps,
  niceAxis,
  intervalsInRange,
  liveSamples,
  niceMax,
  outageIntervals,
  parseVnstatHistory,
  pushLiveSample,
  vnstatEntryTs,
} from '../src/lib/wanHistory';
import type { WanEvent } from '../src/lib/monitor';

test('vnstat buckets become average Mbps, oldest first', () => {
  const pts = bucketsToRates([
    { timestamp: 1700000300, rx: 37_500_000, tx: 7_500_000 },
    { timestamp: 1700000000, rx: 0, tx: 0 },
  ], 300);
  assert.equal(pts.length, 2);
  assert.equal(pts[0].ts, 1700000000);
  assert.equal(pts[1].rxMbps, 1); // 37.5 MB * 8 / 300 s = 1 Mbps
  assert.equal(pts[1].txMbps, 0.2);
});

test('vnstat entries without timestamp use date/time', () => {
  const ts = vnstatEntryTs({ date: { year: 2026, month: 12, day: 10 }, time: { hour: 9, minute: 5 } });
  assert.equal(ts, Math.floor(new Date(2026, 11, 10, 9, 5).getTime() / 1000));
  assert.equal(vnstatEntryTs({}), 0);
});

test('parseVnstatHistory prefers the WAN device and survives missing series', () => {
  const json = { interfaces: [
    { name: 'br-lan', traffic: { fiveminute: [{ timestamp: 10, rx: 300, tx: 0 }] } },
    { name: 'eth1', traffic: { hour: [{ timestamp: 20, rx: 3600, tx: 0 }] } },
  ] };
  const h = parseVnstatHistory(json, 'eth1');
  assert.equal(h.available, true);
  assert.equal(h.iface, 'eth1');
  assert.equal(h.fiveMin.length, 0);
  assert.equal(h.hourly.length, 1);
  assert.equal(parseVnstatHistory({}, 'eth1').available, false);
  assert.equal(parseVnstatHistory({ interfaces: [{ name: 'br-lan', traffic: {} }] }, 'eth1').iface, 'br-lan');
});

test('outage intervals pair down/up events and keep an open outage running', () => {
  const ev: WanEvent[] = [
    { ts: 200, iface: 'wan', action: 'up', ip: '', durationSec: 50 },
    { ts: 150, iface: 'wan', action: 'down', ip: '', durationSec: 0 },
    { ts: 500, iface: 'probe', action: 'up', ip: '', durationSec: 30 },
    { ts: 900, iface: 'wan', action: 'down', ip: '', durationSec: 0 },
  ];
  assert.deepEqual(outageIntervals(ev, 1000), [
    { start: 150, end: 200 },
    { start: 470, end: 500 },
    { start: 900, end: 1000 },
  ]);
  assert.deepEqual(outageIntervals([], 1000), []);
});

test('intervalsInRange clips to the visible range', () => {
  const r = intervalsInRange([{ start: 0, end: 50 }, { start: 90, end: 200 }, { start: 300, end: 400 }], 25, 125);
  assert.deepEqual(r, [{ left: 0, width: 0.25 }, { left: 0.65, width: 0.35 }]);
});

test('niceMax and fmtMbps', () => {
  assert.equal(niceMax(0), 1);
  assert.equal(niceMax(3.5), 5);
  assert.equal(niceMax(17.6), 20);
  assert.equal(niceMax(264), 500);
  assert.equal(fmtMbps(0.421), '0.42');
  assert.equal(fmtMbps(3.46), '3.5');
  assert.equal(fmtMbps(264.4), '264');
});

test('live samples keep one hour and skip duplicate polls', () => {
  clearLiveSamples();
  pushLiveSample(1, 1, 1000);
  pushLiveSample(2, 2, 1001); // same poll, ignored
  pushLiveSample(null, 1, 1010); // no rate yet, ignored
  pushLiveSample(3, 1, 1010);
  pushLiveSample(4, 1, 1000 + 3700); // pushes the first two out of the hour window
  assert.deepEqual(liveSamples().map((p) => p.rxMbps), [4]);
  clearLiveSamples();
});

test('niceAxis gives four round steps that cover the value', () => {
  assert.deepEqual(niceAxis(3.5), { max: 4, step: 1 });
  assert.deepEqual(niceAxis(17.6), { max: 20, step: 5 });
  assert.deepEqual(niceAxis(38), { max: 40, step: 10 });
  assert.deepEqual(niceAxis(9), { max: 10, step: 2.5 });
  assert.deepEqual(niceAxis(0), { max: 1, step: 0.25 });
  assert.equal(fmtAxis(7.5), '7.5');
  assert.equal(fmtAxis(40), '40');
});
