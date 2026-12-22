// U-R3g guard: router replies are read through the schemas in src/lib/schemas.ts. Any new untyped read
// (`call<any>`, `call<Record<string, any>>`, `.data as any`) fails this test. mockUbus.ts is the test
// fixture and is exempt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return sources(p);
    return /\.(ts|svelte)$/.test(d.name) ? [p] : [];
  });
}

const UNTYPED =
  /\bcall<\s*(any|Record<string,\s*any>)\s*>|\.data as (any\b|Record<string,\s*any>)|\(\w+ as any\)\?\.values/;

test('no untyped router reply reads in src (use callChecked / getUciConfig / readFileText)', () => {
  const offenders: string[] = [];
  for (const file of sources('src')) {
    if (file.endsWith('mockUbus.ts')) continue;
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (UNTYPED.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(offenders, []);
});
