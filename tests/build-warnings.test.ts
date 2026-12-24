// U-BUILD-apmode-import: a lazy import() that splits nothing fails `vite build`; other warnings pass through.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// @ts-expect-error -- plain ESM build script without type declarations
import { onBuildWarning, FATAL_BUILD_WARNINGS } from '../scripts/build-warnings.mjs';

test('INEFFECTIVE_DYNAMIC_IMPORT stops the build; other warnings reach the default handler', () => {
  const seen: unknown[] = [];
  const pass = (w: unknown) => seen.push(w);
  assert.throws(
    () => onBuildWarning({ code: 'INEFFECTIVE_DYNAMIC_IMPORT', message: 'src/lib/apMode.ts is dynamically imported' }, pass),
    /Build stopped on INEFFECTIVE_DYNAMIC_IMPORT: src\/lib\/apMode\.ts/
  );
  const other = { code: 'CIRCULAR_DEPENDENCY', message: 'x' };
  onBuildWarning(other, pass);
  onBuildWarning({ message: 'no code' }, pass);
  assert.deepEqual(seen, [other, { message: 'no code' }]);
  assert.deepEqual(FATAL_BUILD_WARNINGS, ['INEFFECTIVE_DYNAMIC_IMPORT']);
});

test('vite.config wires the hook, and Shell imports apMode statically', () => {
  assert.match(readFileSync('vite.config.ts', 'utf8'), /rolldownOptions:\s*\{\s*onwarn:\s*onBuildWarning\s*\}/);
  const shell = readFileSync('src/components/Shell.svelte', 'utf8');
  assert.match(shell, /import \{ finalizeApServices, [^}]*\} from '\.\.\/lib\/apMode';/);
  assert.doesNotMatch(shell, /import\(\s*['"]\.\.\/lib\/apMode['"]\s*\)/);
});

test('audit and meshSync import beaconSession / wireless statically (they were lazy for nothing)', () => {
  const audit = readFileSync('src/lib/audit.ts', 'utf8');
  assert.match(audit, /import \{ autoAuthenticateBeacons, [^}]*\} from '\.\/beaconSession';/);
  assert.doesNotMatch(audit, /import\(\s*['"]\.\/beaconSession['"]\s*\)/);
  const meshSync = readFileSync('src/lib/meshSync.ts', 'utf8');
  assert.match(meshSync, /import \{ radioIdsOf, waitForRadiosHealthy \} from '\.\/wireless';/);
  assert.doesNotMatch(meshSync, /import\(\s*['"]\.\/wireless['"]\s*\)/);
});
