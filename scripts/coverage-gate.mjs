// Phase 6 coverage gate (docs/ENGINEERING_BASELINE.md): at least 95% of lines and functions in the
// API layer, the validators and the stores. Branch coverage is reported, not gated. Reads the
// json-summary that `npm run coverage` writes; exits 1 when an area is below its target.
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';

const TARGET = 95;
const AREAS = {
  'API layer': ['ubus', 'exec', 'uciTx', 'confirm', 'schemas', 'errors', 'poll', 'beaconSession', 'mgmtGuard'],
  Validators: ['validate'],
  Stores: ['stores', 'toast']
};

const summary = JSON.parse(readFileSync('coverage/coverage-summary.json', 'utf8'));
const byFile = new Map(
  Object.entries(summary)
    .filter(([k]) => k !== 'total')
    .map(([k, v]) => [relative(process.cwd(), k), v])
);

let failed = false;
for (const [area, names] of Object.entries(AREAS)) {
  const t = { lines: [0, 0], functions: [0, 0], branches: [0, 0] };
  for (const name of names) {
    const f = byFile.get(`src/lib/${name}.ts`);
    if (!f) {
      console.error(`coverage gate: src/lib/${name}.ts was not loaded by any test`);
      failed = true;
      continue;
    }
    for (const k of Object.keys(t)) {
      t[k][0] += f[k].covered;
      t[k][1] += f[k].total;
    }
  }
  const pct = (k) => (t[k][1] ? (100 * t[k][0]) / t[k][1] : 100);
  const ok = pct('lines') >= TARGET && pct('functions') >= TARGET;
  if (!ok) failed = true;
  console.log(
    `${ok ? 'ok  ' : 'LOW '} ${area.padEnd(10)} lines ${pct('lines').toFixed(1)}%  functions ${pct('functions').toFixed(1)}%  branches ${pct('branches').toFixed(1)}% (target ${TARGET}% lines + functions)`
  );
}
process.exit(failed ? 1 : 0);
