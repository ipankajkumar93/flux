// U-STYLES: static inline styles live in src/utilities.css, one declaration per class.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

const css = readFileSync('src/utilities.css', 'utf8');
const defined = new Set([...css.matchAll(/^\.(u-[\w-]+) \{/gm)].map((m) => m[1]!));
const files = (readdirSync('src', { recursive: true }) as string[]).filter((f) => f.endsWith('.svelte'));
const text = files.map((f) => readFileSync(`src/${f}`, 'utf8')).join('\n');

test('no static inline styles on plain elements (run AUDIT/tools/inline-style-codemod.mjs)', () => {
  const out = execFileSync(process.execPath, ['AUDIT/tools/inline-style-codemod.mjs', '--dry'], { encoding: 'utf8' });
  assert.match(out, /^\[dry\] 0 inline styles/);
});

test('every utility used is defined, and none is left unused', () => {
  const used = new Set([...text.matchAll(/(?<![\w-])u-[a-z][\w-]*/g)].map((m) => m[0]));
  assert.deepEqual(
    [...used].filter((c) => !defined.has(c)),
    [],
    'undefined'
  );
  assert.deepEqual(
    [...defined].filter((c) => !used.has(c)),
    [],
    'unused'
  );
});

test('utilities come before app.css, and shorthands before longhands', () => {
  assert.match(readFileSync('src/main.ts', 'utf8'), /^import '\.\/utilities\.css';\nimport '\.\/app\.css';/);
  const props = [...css.matchAll(/^\.u-[\w-]+ \{ ([a-z-]+):/gm)].map((m) => m[1]!.split('-').length);
  assert.deepEqual(
    props,
    [...props].sort((a, b) => a - b)
  );
});
