// Compiles tests/*.test.ts via Vite's bundled esbuild and runs Node's built-in test runner.
// Keeps zero extra test dependencies and zero runtime overhead in the router bundle.
import { readdirSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

const TEST_DIR = 'tests';
const OUT_DIR = '.tmp-test';

const entries = readdirSync(TEST_DIR)
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => join(TEST_DIR, f));

if (!entries.length) {
  console.error('No *.test.ts files found in tests/.');
  process.exit(1);
}

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

try {
  await build({
    entryPoints: entries,
    outdir: OUT_DIR,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node18',
    packages: 'external',
    outExtension: { '.js': '.mjs' }
  });

  const compiled = entries.map((f) => join(OUT_DIR, f.replace(/^tests\//, '').replace(/\.ts$/, '.mjs')));
  execFileSync(process.execPath, ['--test', ...compiled], { stdio: 'inherit' });
} finally {
  rmSync(OUT_DIR, { recursive: true, force: true });
}
