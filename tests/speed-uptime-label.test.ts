// The Speed & Uptime screen is named the same wherever the UI links to it (uniform naming, 2026-12-15).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Overview Internet card links to "Speed & Uptime", not the old "Downtime & Speed Log"', () => {
  const src = readFileSync('src/screens/NetworkMap.svelte', 'utf8');
  assert.doesNotMatch(src, /Downtime &amp; Speed Log/);
  assert.match(src, /go\('speedlog'\)\}>Speed &amp; Uptime ›</);
});
