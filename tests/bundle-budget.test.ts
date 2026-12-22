// U-X6: the bundle budget check flags each limit and passes a build inside all of them.
import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- plain ESM build script without type declarations
import { checkBudget, BUDGET_KB } from '../scripts/check-budget.mjs';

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
