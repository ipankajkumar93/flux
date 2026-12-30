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
    for (const f of [
      MATRIX,
      'tests/hil/ui-controls.json',
      'tests/hil/coverage-map.json',
      'tests/hil/cases.json',
      'tests/hil/ui-seen.json',
      'package.json'
    ])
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
    assert.match(field(line, 'status') ?? '', /^(pass|partial|fail.*|pending|n\/a)$/, id);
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

const ask = (question: string) => {
  const r = spawnSync('python3', ['-I', 'scripts/hil/test-sheet.py', question], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test('whatever is new comes with its rows, cases and tests', () => {
  assert.equal(ask('--new-ui'), '', 'new controls: run npm run sheet:ui, then add rows for what it lists');
  assert.equal(ask('--unwritten'), '', 'write the cases (tests/hil/cases.json) and a test with proof() for each');
});

test('the list of cases without a test only shrinks by itself, and its entries are real', () => {
  const cases = JSON.parse(readFileSync('tests/hil/cases.json', 'utf8')) as Record<string, string[]>;
  const list = JSON.parse(readFileSync('tests/hil/unwritten.json', 'utf8')) as Record<string, Record<string, string>>;
  for (const [id, open] of Object.entries(list))
    for (const c of Object.keys(open)) assert.ok(cases[id]?.includes(c), `${id}: "${c}" is no case of the sheet`);
  inCopy((dir, sheet) => {
    const file = join(dir, 'tests/hil/unwritten.json');
    writeFileSync(join(dir, 'tests/hil/cases.json'), JSON.stringify({ W1: ["it's on", 'b'], W2: ['c'] }));
    writeFileSync(join(dir, 'tests/hil/w.draft.ts'), "proof('W1', 'it\\'s on'); proof('W3', 'abc c');");
    writeFileSync(file, JSON.stringify({ W1: { "it's on": '', b: 'no phone' } }));
    sheet();
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { W1: { b: 'no phone' } });
    const missing = sheet('--unwritten');
    assert.match(missing, /^W2 \| c$/m, 'a case without a test is named');
    assert.match(missing, /^LOGIN-01 \| no cases written$/m, 'so is a row without cases');
    assert.doesNotMatch(missing, /^W1 /m, 'tested, or with a reason');
  });
});

test('the handover for the other agent gets the status and keeps its text', () => {
  inCopy((dir, sheet) => {
    mkdirSync(join(dir, 'AUDIT'));
    const file = join(dir, 'AUDIT/GEMINI-HANDOVER.md');
    writeFileSync(file, 'before\n<!-- status -->\nold\n<!-- /status -->\nafter\n');
    sheet('--status');
    sheet('--status');
    const text = readFileSync(file, 'utf8');
    assert.match(text, /^before\n<!-- status -->\n[^]*\n<!-- \/status -->\nafter\n$/);
    assert.match(text, new RegExp(`\\*\\*Rows:\\*\\* ${rows.length}: `));
    assert.match(text, /\*\*Next step:\*\* write the missing tests, starting with /);
    assert.doesNotMatch(text, /\bold\b/);
  });
});

test('the handover names the next file of the Gateway round, and nothing when all have a result', () => {
  inCopy((dir) => {
    mkdirSync(join(dir, 'AUDIT/hil-run'), { recursive: true });
    writeFileSync(join(dir, 'AUDIT/hil-run/gw-order.txt'), 's0-first 2\ns2-second-one 5\n');
    const code = `import importlib.util as u; s = u.spec_from_file_location('t', ${JSON.stringify(join(process.cwd(), 'scripts/hil/test-sheet.py'))}); m = u.module_from_spec(s); s.loader.exec_module(m); print(m.gateway_round())`;
    const say = () => spawnSync('python3', ['-c', code], { cwd: dir, encoding: 'utf8' }).stdout.trim();
    assert.match(say(), /0 of 2 files have a result, next: `s0-first`/);
    writeFileSync(join(dir, 'AUDIT/hil-run/1230-1-gw-f_s0_first.json'), '{}');
    assert.match(say(), /1 of 2 files have a result, next: `s2-second-one`/);
    writeFileSync(join(dir, 'AUDIT/hil-run/1230-2-gw-f_s2_second_one.json'), '{}');
    assert.equal(say(), '');
  });
});

type Proof = [row: string, what: string, role: string];
const run = (title: string, status: 'expected' | 'unexpected' | 'skipped', proofs: Proof[] = []) => ({
  title,
  ok: status !== 'unexpected',
  tests: [
    {
      projectName: 'desktop',
      status,
      annotations: proofs.map((p) => ({ type: 'proof', description: p.join(' :: ') }))
    }
  ]
});
const GW = 'Gateway';
const ADP = 'Adopted AP';
const MON = 'Monitored AP';

/** Records runs in a copy of the sheet; `line` reads a row back. */
function recorder(
  cases: Record<string, string[]>,
  use: (record: (...specs: object[]) => void, line: (id: string) => string) => void
) {
  inCopy((dir, sheet) => {
    writeFileSync(join(dir, 'tests/hil/cases.json'), JSON.stringify(cases));
    use(
      (...specs) => {
        const results = { stats: { startTime: '2027-01-02T10:00:00Z' }, suites: [{ suites: [{ specs }] }] };
        writeFileSync(join(dir, 'tests/hil/.results/last.json'), JSON.stringify(results));
        sheet('--record');
      },
      (id) =>
        readFileSync(join(dir, MATRIX), 'utf8')
          .split('\n')
          .find((l) => l.includes(`{ id: ${id},`)) ?? ''
    );
  });
}

test('a row passes only when every case is proven on every role it names', () => {
  assert.equal(field(rows.find((r) => r.id === 'LOGIN-01')!.line, 'roles'), `${GW} + ${ADP} + ${MON}`);
  recorder({ 'LOGIN-01': ['a', 'b'] }, (record, line) => {
    record(
      run('LOGIN-01 x', 'expected', [
        ['LOGIN-01', 'a', GW],
        ['LOGIN-01', 'b', GW]
      ])
    );
    assert.match(line('LOGIN-01'), /status: partial/, 'one role is not enough');
    record(
      run('LOGIN-01 x', 'expected', [
        ['LOGIN-01', 'a', ADP],
        ['LOGIN-01', 'b', ADP],
        ['LOGIN-01', 'a', MON]
      ])
    );
    assert.match(line('LOGIN-01'), /status: partial/, 'one case is open on one role');
    record(run('LOGIN-01 y', 'expected', [['LOGIN-01', 'b', MON]]));
    assert.match(line('LOGIN-01'), /status: pass, tested: 2027-01-02, on: \d+\.\d+\.\d+/);
  });
});

test('no pass without written cases, from a skipped test, or from a test that fails', () => {
  recorder({ W1: ['a'] }, (record, line) => {
    record(run('LOGIN-02 no cases written', 'expected'), run('W1 skipped', 'skipped', [['W1', 'a', GW]]));
    assert.match(line('LOGIN-02'), /status: partial/);
    assert.equal(line('W1'), rows.find((r) => r.id === 'W1')?.line, 'skipped: nothing recorded');
    record(run('W1 x', 'unexpected', [['W1', 'a', GW]]));
    assert.match(line('W1'), /status: fail/, 'the check before the failure does not count');
    record(run('another test that proves W1', 'expected', [['W1', 'a', GW]]));
    assert.match(line('W1'), /status: fail/, 'the test that failed must pass itself');
    record(run('W1 x', 'expected', [['W1', 'a', GW]]));
    assert.match(line('W1'), /status: pass/);
  });
});

test('cases belong to a row of the sheet and are named once', () => {
  const cases = JSON.parse(readFileSync('tests/hil/cases.json', 'utf8')) as Record<string, string[]>;
  for (const [id, list] of Object.entries(cases)) {
    assert.ok(
      rows.some((r) => r.id === id),
      `${id}: no such row`
    );
    assert.ok(list.length && new Set(list).size === list.length, id);
    for (const c of list) assert.doesNotMatch(c, / :: /, id);
  }
  for (const { line, id } of rows)
    if (field(line, 'status') === 'pass') assert.ok(cases[id], `${id}: passed without written cases`);
});
