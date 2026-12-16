import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Regression (Phase 3, C-63 High, 2026-12-15): wrap() swallowed errors ("Something went wrong") and
// returned nothing, so a QR/config was shown for a WireGuard peer that was never added, and a pasted
// client config was cleared after a failed import. (No component-test setup exists yet: source guard.)
test('VPN screen shows the QR and clears forms only after a successful add, with the real error', () => {
  const src = readFileSync(join(process.cwd(), 'src/screens/Vpn.svelte'), 'utf8');
  assert.match(src, /async function wrap\(.*\): Promise<boolean>/, 'wrap reports success');
  assert.match(src, /return true;[\s\S]*?return false;/);
  assert.doesNotMatch(src, /toast\('Something went wrong', 'error'\)/, 'real error text is shown');
  const peer = src.slice(src.indexOf('async function addWgPeer'), src.indexOf('async function addClient'));
  assert.match(peer, /if \(!\(await wrap\(/, 'QR only after the peer was added');
  const client = src.slice(src.indexOf('async function addClient'), src.indexOf('function onFile'));
  assert.match(client, /if \(\s*!\(await wrap\(/, 'pasted config kept after a failure');
});

// Regression (U-R5z, 2026-12-16): the routing-rule draft was cleared even when adding the rule failed.
test('VPN routing keeps the draft after a failed add', () => {
  const src = readFileSync(join(process.cwd(), 'src/screens/Vpn.svelte'), 'utf8');
  const pbr = src.slice(src.indexOf('async function savePbr'));
  assert.match(pbr, /if \(\s*!\(await wrap\([\s\S]*?\)\s*return;\s*pbrName = '';/);
});
