// Bundle budget (Phase 5, U-X6): fails the build when a gzip size goes over its limit.
// Run after `vite build` (npm run build:gz). Sizes are gzip -9 of the files in dist/.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

/** Limits in KB (gzip). Baseline 2026-12-16: entry 47.8, entry CSS 14.6, Shell 117.8, largest other chunk 44.8, total 504.8. Total bumped 600 -> 800 KB on 2026-12-20; confirmed by the user 2026-12-22; 900 KB by the user 2026-12-29. Shell 140 -> 150 KB by the user 2026-12-29. Shell 150 -> 180 KB and total 900 -> 1000 KB by the user 2027-01-02. */
export const BUDGET_KB = { entryJs: 60, entryCss: 20, shell: 180, chunk: 60, total: 1000 };

/**
 * @param {{ name: string, gz: number }[]} files  every JS/CSS asset with its gzip size in bytes
 * @param {{ js: string[], css: string[] }} entry asset names index.html loads directly
 * @returns {string[]} one message per limit exceeded (empty = within budget)
 */
export function checkBudget(files, entry, budget = BUDGET_KB) {
  const kb = (b) => b / 1024;
  const over = [];
  const sum = (names) => files.filter((f) => names.includes(f.name)).reduce((a, f) => a + f.gz, 0);
  const check = (label, bytes, limit) => {
    if (kb(bytes) > limit) over.push(`${label}: ${kb(bytes).toFixed(1)} KB > ${limit} KB`);
  };
  check('login entry JS', sum(entry.js), budget.entryJs);
  check('entry CSS', sum(entry.css), budget.entryCss);
  for (const f of files) {
    if (entry.js.includes(f.name) || entry.css.includes(f.name)) continue;
    if (/^Shell-/.test(f.name)) check(f.name, f.gz, budget.shell);
    else check(f.name, f.gz, budget.chunk);
  }
  check(
    'total JS+CSS',
    files.reduce((a, f) => a + f.gz, 0),
    budget.total
  );
  return over;
}

function main(dist = 'dist') {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const names = (re) => [...html.matchAll(re)].map((m) => m[1].split('/').pop());
  const entry = {
    js: names(/<script[^>]+src="[^"]*?([^"/]+\.js)"/g),
    css: names(/<link[^>]+href="[^"]*?([^"/]+\.css)"/g)
  };
  const dir = join(dist, 'assets');
  const files = readdirSync(dir)
    .filter((n) => /\.(js|css)$/.test(n))
    .map((name) => ({ name, gz: gzipSync(readFileSync(join(dir, name)), { level: 9 }).length }));
  const total = files.reduce((a, f) => a + f.gz, 0) / 1024;
  const over = checkBudget(files, entry);
  if (over.length) {
    console.error(`Bundle budget exceeded:\n  ${over.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`bundle budget ok: total ${total.toFixed(1)} KB gzip (limit ${BUDGET_KB.total} KB)`);
}

/**
 * True only when this script itself was started (`node scripts/check-budget.mjs`).
 * The file-name check matters: the test runner bundles this module into a test file,
 * where import.meta.url is the bundle's URL and equals argv[1] (U-CI-budget-guard).
 */
export function isDirectRun(argv1, moduleUrl) {
  return typeof argv1 === 'string' && /(^|[\\/])check-budget\.mjs$/.test(argv1) && argv1 === fileURLToPath(moduleUrl);
}

if (isDirectRun(process.argv[1], import.meta.url)) main(process.argv[2]);
