// User report 2026-12-24 (screenshot): Software > Update Flux > Sign in to Beacons was laid out with the login
// screen's `.field` (icon input: label beside the box, text pushed right, unequal widths) and three buttons that
// wrapped unevenly. Now the in-app sign-in form (as HealthSignInModal) and a fixed action layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/components/software/BeaconSignInModal.svelte', 'utf8');

test('Sign in to Beacons: stacked labels and full-width inputs, never the login .field', () => {
  assert.doesNotMatch(src, /class="field"/);
  assert.match(src, /<label class="hint bs-label" for="sw-signin-user">/);
  assert.match(src, /<label class="hint bs-label" for="sw-signin-pass">/);
  assert.equal((src.match(/style="width:100%"|\bu-w-100p\b/g) ?? []).length, 2, 'both inputs full width');
  assert.match(src, /\.bs-form\{display:grid;gap:12px\}/);
});

test('Sign in to Beacons: Skip takes its own row, Cancel + Sign in share the next; the HIL button name stays', () => {
  assert.match(src, /\{#snippet actions\(\)\}\s*<div class="bs-actions" class:has-skip=\{canSkip\}>/);
  assert.match(src, /\.bs-actions\{grid-column:1 \/ -1;/, 'spans Modal grid row on narrow screens');
  assert.match(src, /\.bs-actions\.has-skip\{display:grid;grid-template-columns:1fr 1fr\}/);
  assert.match(src, /\.bs-skip\{grid-column:1 \/ -1\}/);
  assert.match(src, /'Skip these & update the rest'/);
  assert.match(src, /'Sign in & Continue'/);
  assert.match(src, /disabled=\{busy \|\| !user\.trim\(\)\}/, 'no sign-in without a user name');
});
