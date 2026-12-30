// U-X6: the bundle budget check flags each limit and passes a build inside all of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBudget, BUDGET_KB, isDirectRun } from '../scripts/check-budget.mjs';
import { withoutMock, NO_MOCK } from '../scripts/no-mock.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// U-CI-budget-guard: bundled into a test, the CLI must not run (CI tests run before dist/ exists).
test('the budget CLI runs only when check-budget.mjs itself is started', () => {
  const script = '/repo/scripts/check-budget.mjs';
  assert.equal(isDirectRun(script, pathToFileURL(script).href), true);
  const bundled = '/repo/.tmp-test/bundle-budget.test.mjs';
  assert.equal(isDirectRun(bundled, pathToFileURL(bundled).href), false);
  assert.equal(isDirectRun(undefined, pathToFileURL(script).href), false);
  assert.equal(isDirectRun('/other/check-budget.mjs', pathToFileURL(script).href), false);
});

const KB = 1024;
const entry = { js: ['index-a.js'], css: ['index-a.css'] };
const ok = [
  { name: 'index-a.js', gz: 40 * KB },
  { name: 'index-a.css', gz: 12 * KB },
  { name: 'Shell-b.js', gz: 110 * KB },
  { name: 'Beacons-c.js', gz: 45 * KB }
];

test('a build inside every limit passes', () => {
  assert.deepEqual(checkBudget(ok, entry), []);
});

test('each limit is enforced', () => {
  const big = (name: string, kb: number) => ok.map((f) => (f.name === name ? { name, gz: kb * KB } : f));
  assert.match(checkBudget(big('index-a.js', BUDGET_KB.entryJs + 1), entry)[0], /login entry JS/);
  assert.match(checkBudget(big('index-a.css', BUDGET_KB.entryCss + 1), entry)[0], /entry CSS/);
  assert.match(checkBudget(big('Shell-b.js', BUDGET_KB.shell + 1), entry)[0], /Shell-b\.js/);
  assert.match(checkBudget(big('Beacons-c.js', BUDGET_KB.chunk + 1), entry)[0], /Beacons-c\.js/);
  const many = [...ok, ...Array.from({ length: Math.ceil(BUDGET_KB.total / 40) }, (_, i) => ({ name: `X${i}.js`, gz: 40 * KB }))];
  assert.ok(checkBudget(many, entry).some((m: string) => /total JS\+CSS/.test(m)));
});

test('U-NOMOCK: a router build gets the stand-in for the fake router, the demo and dev keep the real one', () => {
  const at = (demo: boolean, command: string) => withoutMock(demo).apply({}, { command });
  assert.deepEqual([at(false, 'build'), at(true, 'build'), at(false, 'serve')], [true, false, false]);
  const load = withoutMock(false).load;
  assert.equal(load('/x/src/lib/mockUbus.ts'), NO_MOCK);
  assert.equal(load('/x/src/lib/ubus.ts'), null);
  // Everything the app takes from the mock is in the stand-in; nothing else imports the mock's data.
  const used = new Set<string>();
  for (const f of readdirSync(new URL('../src', import.meta.url), { recursive: true, encoding: 'utf8' })) {
    if (!/\.(ts|svelte)$/.test(f) || /lib\/mock\w+\.ts$/.test(f)) continue;
    const m = /import \{([^}]*)\} from '[./a-z]*\/mockUbus'/.exec(readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8'));
    for (const name of m?.[1]?.split(',') ?? []) used.add(name.trim());
  }
  assert.ok(used.has('MOCK_ENABLED'));
  for (const name of used) assert.match(NO_MOCK, new RegExp(`\\b${name}\\b`), name);
});
