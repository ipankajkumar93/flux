// Network Doctor rows: the title line is as tall as the row icon so text and icon share a centre line
// (user report 2026-12-18: text sat above the checkmark because rows align to the top).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/screens/Doctor.svelte', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');

test('Doctor: finding title line centres on the 38px row icon (U-UI-doctoralign)', () => {
  assert.match(src, /<div class="doc-title">\s*<b>\{f\.title\}<\/b>/);
  const rule = /\.doc-title \{([^}]*)\}/.exec(src)?.[1] ?? '';
  assert.match(rule, /align-items: center/);
  const icon = /\.devrow2 \.ic\{[^}]*height:(\d+)px/.exec(css)?.[1];
  assert.ok(icon, 'row icon height found in app.css');
  assert.match(rule, new RegExp(`min-height: ${icon}px`), 'title line as tall as the icon');
});
