// The hardware test sheet (tests/hil/matrix.yaml) stays complete, readable and up to date.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HUBS, nav } from '../src/lib/nav';

const MATRIX = 'tests/hil/matrix.yaml';
const text = readFileSync(MATRIX, 'utf8');
const rows: { line: string; area: string; id: string }[] = [];
let area = '';
for (const line of text.split('\n')) {
  if (line.startsWith('  ## ')) area = line.slice(5);
  else if (line.startsWith('  - {')) rows.push({ line, area, id: /id: ([^,]+),/.exec(line)?.[1] ?? '' });
}
const field = (line: string, name: string) => new RegExp(`, ${name}: ([^,}]+)`).exec(line)?.[1]?.trim();

/** Runs the sheet script on a copy, so a test never changes the real files. */
function inCopy(run: (dir: string, sheet: (...args: string[]) => string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'flux-sheet-'));
  try {
    mkdirSync(join(dir, 'tests/hil/.results'), { recursive: true });
    for (const f of [MATRIX, 'tests/hil/ui-controls.json', 'tests/hil/coverage-map.json', 'package.json'])
      cpSync(f, join(dir, f));
    run(dir, (...args) => {
      const r = spawnSync('python3', ['-I', resolve('scripts/hil/test-sheet.py'), ...args], {
        cwd: dir,
        encoding: 'utf8'
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    });
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test('every page and tab of the menu has a normal case and at least one that goes wrong', () => {
  const pages = nav.flatMap((g) => g.items).flatMap((i) => HUBS[i.id]?.tabs.map((t) => t.label) ?? [i.label]);
  for (const page of pages) {
    const kinds = rows.filter((r) => r.area === page).map((r) => field(r.line, 'kind'));
    assert.ok(kinds.includes('happy'), `${page}: no happy row in ${MATRIX}`);
    assert.ok(
      kinds.some((k) => k !== 'happy' && k !== 'ui'),
      `${page}: no edge, failure, conflict, recovery or security row`
    );
  }
});

test('rows are complete: own id, known values, a day for every pass', () => {
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, 'an id is used twice');
  for (const { line, id } of rows) {
    assert.match(field(line, 'kind') ?? '', /^(happy|edge|failure|conflict|recovery|security|ui|upgrade)$/, id);
    assert.match(field(line, 'status') ?? '', /^(pass|fail.*|pending|n\/a)$/, id);
    assert.ok(field(line, 'roles') && field(line, 'feature'), id);
    if (field(line, 'status') === 'pass') assert.match(field(line, 'tested') ?? '', /^~?\d{4}-\d\d-\d\d$/, id);
  }
});

test('scripts named in the sheet exist', () => {
  const specs = readdirSync('tests/hil').filter((f) => f.endsWith('.hil.ts'));
  for (const { line, id } of rows) {
    const spec = /^[\w.-]+/.exec(field(line, 'spec') ?? '')?.[0];
    if (spec)
      assert.ok(
        specs.some((f) => f.startsWith(spec.replace(/\.hil\.ts$/, ''))),
        `${id}: ${spec}`
      );
  }
});

test('every control of the UI list has a test, and the readable sheet is current', () => {
  inCopy((dir, sheet) => {
    assert.equal(sheet('--missing').trim(), '');
    sheet();
    const made = readFileSync(join(dir, 'tests/hil/TEST-SHEET.md'), 'utf8');
    assert.equal(made, readFileSync('tests/hil/TEST-SHEET.md', 'utf8'), 'run npm run sheet');
  });
});

test('a router run writes day and version, clears re-test on a pass and marks a failure', () => {
  inCopy((dir, sheet) => {
    const spec = (title: string, ok: boolean, status = 'expected') => ({ title, ok, tests: [{ status }] });
    const specs = [
      spec('@mutate @a10 A10 Alerts', true),
      spec('@dv2 DV2-MON Devices', false, 'unexpected'),
      spec('@w1 W1 Wi-Fi', false, 'skipped')
    ];
    const results = { stats: { startTime: '2027-01-02T10:00:00Z' }, suites: [{ suites: [{ specs }] }] };
    writeFileSync(join(dir, 'tests/hil/.results/last.json'), JSON.stringify(results));
    const outdated = text.replace(/(id: A10,.*status: \w+)/, '$1, retest: changed since');
    assert.notEqual(outdated, text);
    writeFileSync(join(dir, MATRIX), outdated);
    sheet('--record');
    const after = readFileSync(join(dir, MATRIX), 'utf8').split('\n');
    const line = (id: string) => after.find((l) => l.includes(`{ id: ${id},`)) ?? '';
    assert.match(line('A10'), /status: pass, tested: 2027-01-02, on: \d+\.\d+\.\d+/);
    assert.doesNotMatch(line('A10'), /retest/);
    assert.match(line('DV2-MON'), /status: fail/);
    assert.equal(line('W1'), rows.find((r) => r.id === 'W1')?.line, 'skipped: nothing recorded');
    assert.equal(after.filter((l, i) => l !== text.split('\n')[i]).length, 2, 'no other line changes');
  });
});
