// Access Map screen helpers (U-TD9b): purpose store hardening, outcome/labels, route registration.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  loadPurposes,
  savePurposes,
  outcome,
  becauseText,
  mismatchText,
  endpointLabel,
  PURPOSE_STORAGE_KEY
} from '../src/lib/accessMapView';
import { INTERNET, ROUTER, type AccessPath } from '../src/lib/accessMap';
import { HUBS, QUICK_PAGES } from '../src/lib/nav';

const mem = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

test('loadPurposes keeps only valid zone names and known purposes; bad JSON or shapes give {}', () => {
  const s = mem({
    [PURPOSE_STORAGE_KEY]: JSON.stringify({
      guest: 'guests',
      iot: 'smart-home',
      lan: 'admin',
      'bad zone': 'kids',
      ['x'.repeat(40)]: 'kids'
    })
  });
  assert.deepEqual(loadPurposes(s), { guest: 'guests', iot: 'smart-home' });
  assert.deepEqual(loadPurposes(mem({ [PURPOSE_STORAGE_KEY]: '{oops' })), {});
  assert.deepEqual(loadPurposes(mem({ [PURPOSE_STORAGE_KEY]: '["guests"]' })), {});
  assert.deepEqual(loadPurposes(mem({ [PURPOSE_STORAGE_KEY]: 'null' })), {});
  assert.deepEqual(loadPurposes(mem()), {});
  assert.deepEqual(loadPurposes(undefined), {});
});

test('savePurposes drops unset entries and survives a throwing storage', () => {
  const s = mem();
  savePurposes({ guest: 'guests', lan: undefined }, s);
  assert.equal(s.m.get(PURPOSE_STORAGE_KEY), '{"guest":"guests"}');
  assert.doesNotThrow(() =>
    savePurposes(
      { guest: 'guests' },
      {
        setItem: () => {
          throw new Error('QuotaExceeded');
        }
      }
    )
  );
});

const P = (o: Partial<AccessPath>): AccessPath => ({
  from: 'lan',
  to: 'guest',
  allowed: false,
  because: 'default-policy',
  exceptions: [],
  ...o
});

test('outcome: allowed / blocked / partly when exceptions change part of the traffic', () => {
  assert.equal(outcome(P({ allowed: true })), 'allowed');
  assert.equal(outcome(P({})), 'blocked');
  assert.equal(
    outcome(P({ exceptions: [{ id: 'r', name: 'r', allow: true, kind: 'rule', what: 'tcp 22' }] })),
    'partly'
  );
});

test('every reason and mismatch has a sentence; rule names are quoted', () => {
  for (const because of ['forwarding', 'default-policy', 'zone-input', 'zone-forward', 'rule', 'no-wan'] as const) {
    for (const allowed of [true, false]) assert.ok(becauseText(P({ because, allowed, ref: 'R1' })).length > 5);
  }
  assert.match(becauseText(P({ because: 'rule', ref: 'Block-IoT' })), /Block-IoT/);
  for (const code of [
    'open-from-internet',
    'forwards-in',
    'no-internet',
    'reaches-other',
    'reaches-router',
    'no-isolation'
  ] as const) {
    assert.match(mismatchText({ zone: 'guest', code, severity: 'warn', other: 'X' }), /guest|X/);
  }
  assert.equal(endpointLabel(ROUTER), 'This router');
  assert.equal(endpointLabel(INTERNET), 'The internet');
  assert.equal(endpointLabel('iot'), 'iot');
});

test('route: accessmap is a Security & Firewall tab, a quick page and has a lazy loader', () => {
  assert.ok(HUBS['security-firewall']!.tabs.some((t) => t.id === 'access-map'));
  assert.ok(QUICK_PAGES.some((p) => p.id === 'access-map'));
  const shell = readFileSync(new URL('../src/components/Shell.svelte', import.meta.url), 'utf8');
  assert.match(shell, /'access-map': \(\) => import\('\.\.\/screens\/AccessMap\.svelte'\)/);
});

test('Access Map read model never writes; write side goes through rollback confirm and read-only guard (U-TD9c)', () => {
  const readSrc = [
    'src/lib/accessMap.ts',
    'src/lib/accessMapView.ts',
    'src/components/accessMap/PathRow.svelte',
    'src/components/accessMap/AccessMatrix.svelte',
    'src/components/accessMap/ZonePanel.svelte'
  ]
    .map((p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'))
    .join('\n');
  assert.doesNotMatch(readSrc, /uci(Set|Add|Delete|Apply|Commit)|Apply\(|execFile|file\.exec/);
  const fixSrc = readFileSync(new URL('../src/lib/accessMapFix.ts', import.meta.url), 'utf8');
  assert.match(fixSrc, /applyWithVerifiedConfirm/);
  const screenSrc = readFileSync(new URL('../src/screens/AccessMap.svelte', import.meta.url), 'utf8');
  assert.match(screenSrc, /if \(readOnly\) return;/);
  assert.match(screenSrc, /<Modal/);
});

test('accessMatrix: zones then router and internet as columns, internet as last row, no internet->internet cell (U-TD9ui)', async () => {
  const { buildAccessMap } = await import('../src/lib/accessMap');
  const { accessMatrix, cellLabel, exceptionsLabel } = await import('../src/lib/accessMapView');
  const fw = {
    lan: { '.type': 'zone', name: 'lan', network: ['lan'], input: 'ACCEPT', forward: 'ACCEPT' },
    wan: { '.type': 'zone', name: 'wan', network: ['wan'], input: 'REJECT', forward: 'REJECT', masq: '1' },
    guest: { '.type': 'zone', name: 'guest', network: ['guest'], input: 'REJECT', forward: 'REJECT' },
    f: { '.type': 'forwarding', src: 'lan', dest: 'wan' }
  } as unknown as Parameters<typeof buildAccessMap>[0];
  const m = accessMatrix(buildAccessMap(fw));
  assert.deepEqual(m.cols, ['lan', 'guest', ROUTER, INTERNET]);
  assert.deepEqual(
    m.rows.map((r) => r.from),
    ['lan', 'guest', INTERNET]
  );
  const cell = (from: string, to: string) => m.rows.find((r) => r.from === from)!.cells.find((c) => c.to === to)!;
  assert.equal(cell('lan', 'lan').path, undefined, 'one-network zone has no inside path');
  assert.equal(cell(INTERNET, INTERNET).path, undefined);
  assert.equal(cell('lan', INTERNET).path?.allowed, true);
  assert.equal(cellLabel(cell('guest', 'lan')), 'guest to lan: Blocked');
  assert.equal(cellLabel(cell('lan', 'lan')), 'lan to lan: not applicable');
  assert.equal(exceptionsLabel(1), '1 exception');
  assert.equal(exceptionsLabel(3), '3 exceptions');
});

test('"Not shown" summary keeps the count next to its label (one flex child of .adv summary) (U-TD9ui)', () => {
  const src = readFileSync(new URL('../src/screens/AccessMap.svelte', import.meta.url), 'utf8');
  const sum = src.slice(src.indexOf('<summary>'), src.indexOf('</summary>'));
  assert.match(sum, /^<summary>\s*(<!--[^]*?-->\s*)?<span class="am-sum">[^]*class="cnt-pill"[^]*<\/span>\s*$/);
});
