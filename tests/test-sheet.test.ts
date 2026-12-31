// The hardware test sheet (tests/hil/matrix.yaml) stays complete, readable and up to date.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

test('the spreadsheet holds every row and every case with its state', () => {
  inCopy((dir, sheet) => {
    const cases = JSON.parse(readFileSync('tests/hil/cases.json', 'utf8')) as Record<string, string[]>;
    const proven = { [cases['LOGIN-04']![0]!]: { Gateway: '2026-12-30 0.4.2' } };
    writeFileSync(join(dir, 'tests/hil/proof.json'), JSON.stringify({ 'LOGIN-04': { proven, failed: [] } }));
    sheet();
    const read = `import json,re,sys,zipfile
from xml.sax.saxutils import unescape
z=zipfile.ZipFile('AUDIT/TEST-SHEET.xlsx')
rows=lambda n:[[unescape(c) for c in re.findall(r'<t [^>]*>(.*?)</t>',r,re.S)] for r in re.findall(r'<row .*?</row>',z.read(f'xl/worksheets/sheet{n}.xml').decode(),re.S)[1:]]
print(json.dumps([rows(2),rows(3)]))`;
    const r = spawnSync('python3', ['-I', '-c', read], { cwd: dir, encoding: 'utf8', maxBuffer: 50e6 });
    assert.equal(r.status, 0, r.stderr);
    const [tests, single] = JSON.parse(r.stdout) as [string[][], string[][]];
    assert.deepEqual(
      tests.map((t) => t[0]),
      rows.map((x) => x.id)
    );
    assert.deepEqual(
      single.map((c) => [c[0], c[2]]),
      rows.flatMap((x) => (cases[x.id] ?? []).map((c) => [x.id, c]))
    );
    const mine = cases['LOGIN-04']!;
    assert.equal(tests.find((t) => t[0] === 'LOGIN-04')![2], `1 of ${mine.length}`);
    assert.deepEqual(
      single.filter((c) => c[0] === 'LOGIN-04').map((c) => c[3]),
      mine.map((_, i) => (i ? 'Pending' : 'Pass'))
    );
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
  inCopy((dir, sheet) => {
    mkdirSync(join(dir, 'AUDIT/hil-run'), { recursive: true });
    writeFileSync(join(dir, 'AUDIT/hil-run/gw-order.txt'), 's0-first 2\ns2-second-one 5\n');
    const say = () => sheet('--next').trim();
    assert.match(say(), /0 of 2 files have a result, next: `s0-first`/);
    writeFileSync(join(dir, 'AUDIT/hil-run/1230-1-gw-f_s0_first.json'), '{}');
    assert.match(say(), /1 of 2 files have a result, next: `s2-second-one`/);
    writeFileSync(join(dir, 'AUDIT/hil-run/1230-2-gw-f_s2_second_one.json'), '{}');
    assert.equal(say(), '');
  });
});

test('the spreadsheet the user reads matches the rows, cases and results of now', (t) => {
  const mine = 'AUDIT/TEST-SHEET.xlsx';
  if (!existsSync('AUDIT')) return t.skip('AUDIT/ is not in the repository');
  assert.ok(existsSync(mine), 'run npm run sheet');
  inCopy((dir, sheet) => {
    for (const f of ['tests/hil/proof.json', 'tests/hil/unwritten.json']) if (existsSync(f)) cpSync(f, join(dir, f));
    sheet();
    // Every tab but the Overview, which holds the time; its numbers are formulas over the others.
    const read = `import sys,zipfile
a,b=(zipfile.ZipFile(f) for f in sys.argv[1:])
print(','.join(n for n in b.namelist() if n!='xl/worksheets/sheet1.xml' and (n not in a.namelist() or a.read(n)!=b.read(n))))`;
    const r = spawnSync('python3', ['-I', '-c', read, resolve(mine), join(dir, mine)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), '', 'the spreadsheet is old: run npm run sheet');
  });
});

test('both agents have the rule to keep the spreadsheet of the user up to date', () => {
  for (const f of ['CLAUDE.md', 'GEMINI.md', 'AUDIT/GEMINI-HANDOVER.md']) {
    const said = readFileSync(f, 'utf8');
    assert.ok(said.includes('AUDIT/TEST-SHEET.xlsx') && said.includes('npm run sheet'), f);
  }
});

test('both agents know the two commands of the user, "Take over" and "Hand over"', () => {
  for (const f of ['CLAUDE.md', 'GEMINI.md', 'AUDIT/GEMINI-HANDOVER.md'])
    for (const command of ['"Take over"', '"Hand over"'])
      assert.ok(readFileSync(f, 'utf8').includes(command), `${f}: ${command}`);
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

test('the sheet writes down the version that is on the routers, not the one of package.json', () => {
  inCopy((dir, sheet) => {
    mkdirSync(join(dir, 'AUDIT/hil-run'), { recursive: true });
    writeFileSync(join(dir, 'AUDIT/hil-run/flux-version'), '9.8.7\n');
    writeFileSync(join(dir, 'tests/hil/cases.json'), JSON.stringify({ W1: ['a'] }));
    const suites = [{ specs: [run('W1 x', 'expected', [['W1', 'a', GW]])] }];
    writeFileSync(
      join(dir, 'tests/hil/.results/last.json'),
      JSON.stringify({ stats: { startTime: '2027-01-02T10:00:00Z' }, suites })
    );
    sheet('--record');
    assert.match(readFileSync(join(dir, MATRIX), 'utf8'), /\{ id: W1,.*status: pass, tested: 2027-01-02, on: 9\.8\.7/);
  });
});

test('a failure whose test was renamed is dropped, one whose test still exists stays', () => {
  inCopy((dir, sheet) => {
    writeFileSync(join(dir, 'tests/hil/cases.json'), JSON.stringify({ W1: ['a'], W2: ['a'] }));
    const failed = (id: string, what: string) => ({
      [id]: { day: '2027-01-02', failed: [`desktop: ${id}-ADP ${what}`], proven: {} }
    });
    writeFileSync(
      join(dir, 'tests/hil/proof.json'),
      JSON.stringify({ ...failed('W1', 'old title'), ...failed('W2', 'same title') })
    );
    writeFileSync(
      join(dir, 'list.json'),
      JSON.stringify({ suites: [{ specs: [run('W1 new title', 'expected'), run('W2 same title', 'expected')] }] })
    );
    sheet('--renamed', 'list.json');
    const proof = JSON.parse(readFileSync(join(dir, 'tests/hil/proof.json'), 'utf8')) as Record<
      string,
      { failed: string[] }
    >;
    assert.deepEqual([proof.W1!.failed.length, proof.W2!.failed.length], [0, 1]);
    assert.match(readFileSync(join(dir, MATRIX), 'utf8'), /\{ id: W1,.*status: partial/, 'nothing proven: no pass');
  });
});
