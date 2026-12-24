import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Regression (HW-49, HIL 2026-12-23, R2 Adopted AP): the Gateway's Wi-Fi key field is locked, and its
// Show password button was disabled with it, so the AP's admin could not view the key (Share QR showed it).
test('HW-49: Show password stays usable on a locked field that has a value; inputs stay disabled', () => {
  const s = readFileSync('src/components/PasswordInput.svelte', 'utf8');
  const btn = s.slice(s.indexOf('<button'), s.indexOf('</button>'));
  assert.match(btn, /disabled=\{disabled && !value\}/);
  assert.equal((s.match(/^\s+\{disabled\}$/gm) ?? []).length, 2, 'both inputs (shown / hidden) remain disabled');
});
