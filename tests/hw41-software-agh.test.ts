import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FEATURE_APPS, featureAppsFor } from '../src/lib/software';
import { createMockRouter } from './helpers/mockRouter';
import { loadProtection } from '../src/lib/protection';

// Regression (HW-41, HIL 2026-12-23): Protection & Adblock's "Install adguardhome ›" opened Software,
// which had no Install button for it. Every package a not-installed card sends you to must be offered.
test('HW-41: every package the Protection cards install is offered on Software (Gateway)', () => {
  const src = readFileSync('src/lib/protection.ts', 'utf8');
  const pkgs = [...src.matchAll(/pkg: '([a-z0-9-]+)'/g)].map((m) => m[1]);
  assert.deepEqual(pkgs.sort(), ['adblock', 'adguardhome', 'banip']);
  const offered = new Set(featureAppsFor(false).map((a) => a.pkg));
  for (const p of pkgs) assert.ok(offered.has(p), `${p} offered on Software`);
  assert.equal(FEATURE_APPS.find((a) => a.pkg === 'adguardhome')?.screen, 'protection-adblock');
  assert.ok(!featureAppsFor(true).some((a) => a.pkg === 'adguardhome'), 'not offered on an Adopted AP (DNS stays on the Gateway)');
});

// Regression (HW-42, HIL 2026-12-23): with Flux on https the AdGuard Home link was https://<router>:3000/,
// but its dashboard is plain HTTP (TLS "wrong version number").
test('HW-42: the AdGuard Home link is plain http on port 3000', async () => {
  const r = createMockRouter({ uci: { adguardhome: { config: { '.type': 'adguardhome' } } }, stats: { '/usr/bin/AdGuardHome': { type: 'file' } } });
  try {
    const agh = (await loadProtection()).find((f) => f.id === 'adguardhome');
    assert.match(agh?.link ?? '', /^http:\/\/[^/]+:3000\/$/);
  } finally {
    r.restore();
  }
});
