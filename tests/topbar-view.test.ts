// Top bar bell and pill texts split out in U-R5t.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { FleetAuditReport } from '../src/lib/audit';
import {
  alertChipText,
  alertRoutersOf,
  badgeText,
  updateChipVersion,
  updateRowHint,
  wanPillText,
  wanPillTitle
} from '../src/lib/topbarView';

const router = (ip: string, findings: number, outOfSync = false) => ({
  ip,
  name: `r-${ip}`,
  role: 'adopt' as const,
  authenticated: true,
  reachable: true,
  profileRev: '',
  outOfSync,
  findings: Array.from({ length: findings }, (_, i) => ({ title: `finding ${i}` })),
  drift: []
});

test('alert rows: findings, audit drift, and mesh-only out-of-sync APs', () => {
  const report = {
    routers: [router('10.0.0.1', 0), router('10.0.0.2', 2), router('10.0.0.3', 0, true), router('10.0.0.4', 0)]
  } as unknown as FleetAuditReport;
  const rows = alertRoutersOf(report, {
    outOfSyncIps: ['10.0.0.4', '10.0.0.9'],
    outOfSyncNames: { '10.0.0.9': 'attic' }
  });
  assert.deepEqual(
    rows.map((r) => [r.ip, r.count, r.outOfSync, r.topTitle, r.name]),
    [
      ['10.0.0.2', 2, false, 'finding 0', 'r-10.0.0.2'],
      ['10.0.0.3', 1, true, 'Wi-Fi configuration out of sync', 'r-10.0.0.3'],
      ['10.0.0.4', 1, true, 'Wi-Fi configuration out of sync', 'r-10.0.0.4'],
      ['10.0.0.9', 1, true, 'Adopted AP is out of sync', 'attic']
    ]
  );
  assert.deepEqual(alertRoutersOf(null, { outOfSyncIps: [], outOfSyncNames: {} }), []);
  assert.equal(alertRoutersOf(null, { outOfSyncIps: ['10.0.0.7'], outOfSyncNames: {} })[0]!.name, '10.0.0.7');
});

test('badge, chips and pill texts', () => {
  assert.equal(badgeText(7), '7');
  assert.equal(badgeText(120), '99+');
  assert.equal(alertChipText({ outOfSync: true, count: 3 }), 'Out of sync');
  assert.equal(alertChipText({ outOfSync: false, count: 1 }), '1 issue');
  assert.equal(alertChipText({ outOfSync: false, count: 2 }), '2 issues');
  assert.equal(updateChipVersion('1.4.0-r2'), '1.4.0');
  assert.equal(updateChipVersion('1.4.0-3'), '1.4.0');
  assert.equal(
    updateRowHint({ role: 'monitor', installedVersion: '1.3.0', availableVersion: '1.4.0' }),
    'Monitored AP · 1.3.0 → 1.4.0'
  );
  assert.equal(
    updateRowHint({ role: 'gateway', installedVersion: '', availableVersion: '1.4.0' }),
    'Gateway · Update available'
  );
  assert.equal(wanPillText(null), 'Checking…');
  assert.equal(wanPillText(false), 'Offline');
  assert.equal(wanPillTitle(true), 'Internet is online · auto-refreshes every 5s');
});
