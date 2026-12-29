// SQM is named SQM everywhere a user looks for it (user, 2026-12-22): it was hidden behind "QoS".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const files = [
  'src/lib/nav.ts',
  'src/screens/Qos.svelte',
  'src/lib/software.ts',
  'src/lib/services.ts',
  'src/components/Login.svelte',
  'src/lib/audit.ts'
];

test('no user-facing "QoS" label is left for the SQM feature', () => {
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const old of [
      'Smart Queue (QoS)',
      'QoS (Smart Queue)',
      'Traffic & QoS',
      "'QoS'",
      'restore QoS',
      'Turn on Smart Queue'
    ]) {
      assert.ok(!src.includes(old), `${f} still says ${old}`);
    }
  }
  const nav = readFileSync('src/lib/nav.ts', 'utf8');
  assert.match(nav, /label: 'Traffic & Performance'/);
  assert.match(nav, /\{ id: 'sqm', label: 'SQM' \}/);
});
