// Phase 5, U-X7: every user-facing string goes through tr('key', 'English'); the English catalog
// (src/locales/en.json) is generated from those calls and must stay in sync with them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { get } from 'svelte/store';
import { locale, registerMessages, tr } from '../src/lib/i18n';
// @ts-expect-error plain .mjs build script without type declarations
import { extract, CATALOG } from '../scripts/i18n-extract.mjs';
import { untr } from './helpers/source';

test('tr: English from the call, {vars} filled, a registered translation wins', () => {
  assert.equal(tr('test.hello', 'Hello {name}', { name: 'Ana' }), 'Hello Ana');
  assert.equal(tr('test.none', '{n} devices', { n: undefined }), ' devices', 'a missing value renders as nothing');
  const before = get(locale);
  try {
    registerMessages('xx', { 'test.hello': 'Hola {name}' });
    locale.set('xx');
    assert.equal(tr('test.hello', 'Hello {name}', { name: 'Ana' }), 'Hola Ana');
    assert.equal(tr('test.other', 'Untranslated'), 'Untranslated', 'falls back to the English in the call');
  } finally {
    locale.set(before);
  }
});

test('catalog: one English text per key, and en.json matches the tr() calls in src/', () => {
  const { catalog, conflicts } = extract('src') as { catalog: Record<string, string>; conflicts: string[] };
  assert.deepEqual(conflicts, []);
  assert.ok(Object.keys(catalog).length > 2000);
  assert.deepEqual(JSON.parse(readFileSync(CATALOG as string, 'utf8')), catalog, 'run npm run i18n:extract');
});

test('no raw user-facing text left in markup or in toasts/errors (codemods find nothing)', () => {
  const markup = execFileSync(process.execPath, ['AUDIT/tools/i18n-codemod.mjs', '--dry'], { encoding: 'utf8' });
  assert.match(markup, /^\[dry\] 0 strings/);
  const script = execFileSync(process.execPath, ['AUDIT/tools/i18n-script-codemod.mjs', '--dry'], { encoding: 'utf8' });
  assert.match(script, /^\[dry\] 0 strings/);
});

test('untr reads tr() calls back as the source text they replaced (source-scan tests rely on it)', () => {
  assert.equal(untr(`<p>{tr('a.b', 'Hello {name}', { name: r.name })}</p>`), '<p>Hello {r.name}</p>');
  assert.equal(untr(`<Help text={tr('a.c', 'It\\'s on')} />`), `<Help text="It's on" />`);
  assert.equal(
    untr(`{busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}`),
    `{busy ? 'Applying…' : 'Apply'}`
  );
});

test('extract: Prettier-wrapped calls and double-quoted English are read like single-line calls (U-TD11)', () => {
  const root = mkdtempSync(join(tmpdir(), 'flux-i18n-'));
  try {
    mkdirSync(join(root, 'lib'));
    writeFileSync(join(root, 'lib/i18n.ts'), '');
    writeFileSync(
      join(root, 'a.ts'),
      `x = tr(\n  'a.wrapped',\n  'Wrapped text'\n);\ny = tr('a.dq', "The router's port");\nz = tr('a.one', 'One line');\n`
    );
    const { catalog, conflicts } = extract(root) as { catalog: Record<string, string>; conflicts: string[] };
    assert.deepEqual(conflicts, []);
    assert.deepEqual(catalog, { 'a.wrapped': 'Wrapped text', 'a.dq': "The router's port", 'a.one': 'One line' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
