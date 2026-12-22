// U-TD7a: every piece of state Flux writes is in the registry (src/lib/fluxState.ts), so the keep list,
// heal and snapshots cover it. A new /etc/flux path, Flux file elsewhere in /etc, or browser key that is
// not registered fails here (user decision 2026-12-18: preserve everything Flux customises).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FLUX_STATE, keepList, stateEntryFor } from '../src/lib/fluxState';

const root = new URL('..', import.meta.url).pathname;
function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(join(root, dir))) {
    const p = join(dir, f);
    if (statSync(join(root, p)).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const routerSrc = [
  ...walk('openwrt/files'),
  ...walk('openwrt/files-mesh'),
  ...walk('openwrt/files-full'),
  'openwrt/Makefile'
];
const uiSrc = walk('src').filter((f) => /\.(ts|svelte)$/.test(f) && !f.endsWith('mockUbus.ts'));
const read = (f: string) => readFileSync(join(root, f), 'utf8');

test('every Flux-owned router path in the code is registered', () => {
  const found = new Set<string>();
  const pat =
    /\/etc\/flux\/[A-Za-z0-9_.-]+|\/etc\/(?:nftables\.d|umdns|apk\/repositories\.d|apk\/keys)\/flux[A-Za-z0-9_.-]*/g;
  for (const f of [...routerSrc, ...uiSrc]) for (const m of read(f).matchAll(pat)) found.add(m[0]);
  assert.ok(found.size >= 6, `scan found the known paths (${[...found].join(', ')})`);
  const missing = [...found].filter((p) => !stateEntryFor(p));
  assert.deepEqual(missing, [], 'register these in src/lib/fluxState.ts');
});

test('every Flux browser storage key in the code is registered', () => {
  const keys = new Set<string>();
  for (const f of uiSrc) {
    const s = read(f);
    for (const m of s.matchAll(/(?:local|session)Storage\??\.(?:get|set|remove)Item\(\s*'(flux[-_][\w-]+)'/g))
      keys.add(m[1]!);
    for (const m of s.matchAll(/\b[A-Z_]*KEY\s*=\s*'(flux[-_][\w-]+)'/g)) keys.add(m[1]!);
    for (const m of s.matchAll(/createRollbackTracker\([^)]*'(flux[-_][\w-]+)'/g)) keys.add(m[1]!);
  }
  assert.ok(keys.size >= 8, `scan found the known keys (${[...keys].join(', ')})`);
  const registered = new Set(FLUX_STATE.filter((e) => e.where.startsWith('browser')).map((e) => e.path));
  assert.deepEqual(
    [...keys].filter((k) => !registered.has(k)),
    [],
    'register these in src/lib/fluxState.ts'
  );
});

test('keep list: everything that must survive and OpenWrt does not keep (VERIFIED on 25.12.6)', () => {
  assert.deepEqual(keepList(), [
    '/etc/flux/',
    '/etc/umdns/flux.json',
    '/etc/apk/repositories.d/flux.list',
    '/etc/apk/keys/flux.pem',
    '/etc/sysupgrade.conf'
  ]);
  for (const e of FLUX_STATE) {
    if (e.where.startsWith('browser')) assert.equal(e.kept, 'n/a', e.path);
    else assert.notEqual(e.kept, 'n/a', e.path);
  }
  assert.equal(new Set(FLUX_STATE.map((e) => e.path)).size, FLUX_STATE.length, 'no duplicates');
});

test('stateEntryFor: exact file or inside a registered directory; nothing else', () => {
  assert.equal(stateEntryFor('/etc/flux/pre-adopt/network')?.path, '/etc/flux/pre-adopt/');
  assert.equal(stateEntryFor('/etc/flux/pre-adopt')?.path, '/etc/flux/pre-adopt/', 'the directory itself');
  assert.equal(stateEntryFor('/etc/config/firewall')?.path, '/etc/config/');
  assert.equal(stateEntryFor('/etc/config/flux')?.path, '/etc/config/flux');
  assert.equal(stateEntryFor('/etc/flux/unknown.json'), undefined);
  assert.equal(stateEntryFor('flux-theme'), undefined, 'browser keys are not router paths');
});

test('shipped keep.d file lists exactly keepList() (U-TD7c1)', () => {
  const lines = read('openwrt/files/lib/upgrade/keep.d/flux')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(lines, keepList());
  const mk = read('openwrt/Makefile');
  assert.match(mk, /\$\(INSTALL_DATA\) \.\/files\/lib\/upgrade\/keep\.d\/flux \$\(1\)\/lib\/upgrade\/keep\.d\/flux/);
});
