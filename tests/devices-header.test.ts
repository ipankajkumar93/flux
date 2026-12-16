// Devices panel header (user request 2026-12-16): search centred between the title and the actions,
// and Refresh to the right of the auto-refresh timer (same order as System Log).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readUi } from './helpers/source';

const src = readUi('src/screens/Devices.svelte');

test('Refresh comes after the auto-refresh timer, then the exports', () => {
  const head = src.slice(src.indexOf('<div class="dev-head-r">'));
  const badge = head.indexOf('<AutoRefreshBadge');
  const refresh = head.indexOf('Refresh\n');
  const csv = head.indexOf("downloadText('flux-devices.csv'");
  assert.ok(badge >= 0 && refresh > badge && csv > refresh, 'order: timer, Refresh, CSV');
});

test('search is centred: equal flexible sides on wider screens, full row on phones', () => {
  assert.match(src, /<h2 class="dev-head-l">/);
  assert.match(src, /class="tsearch dev-search"/);
  assert.match(src, /@media \(min-width: 641px\) \{\s*\.dev-head-l,\s*\.dev-head-r \{\s*flex: 1 1 0;/);
  assert.match(src, /\.dev-head-r \{\s*justify-content: flex-end;/);
});
