// The Speed & Uptime screen is named the same wherever the UI links to it (uniform naming, 2026-12-15).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSource } from './helpers/source';

test('Overview Internet card links to "Speed & Uptime", not the old "Downtime & Speed Log"', () => {
  const src = readSource('src/screens/NetworkMap.svelte');
  assert.doesNotMatch(src, /Downtime &amp; Speed Log/);
  assert.match(src, /go\('speed-uptime'\)\}>Speed (?:&amp;|&) Uptime ›</);
});
