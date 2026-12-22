// U-R4b guard: colours come from the design tokens in src/app.css. A hex colour in a component, screen or
// lib module fails this test (use var(--token); add the token to app.css for both themes if it is new).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { bandStroke } from '../src/lib/net';

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return sources(p);
    return /\.(ts|svelte)$/.test(d.name) ? [p] : [];
  });
}

const HEX = /(?<![\w&])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/;

test('no hex colours outside src/app.css', () => {
  const offenders: string[] = [];
  for (const file of sources('src')) {
    if (file.endsWith('mockUbus.ts')) continue;
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (HEX.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(offenders, []);
});

test('every band colour is a token that app.css defines', () => {
  const css = readFileSync('src/app.css', 'utf8');
  for (const value of Object.values(bandStroke)) {
    const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
    assert.ok(name, `${value} is not a var(--token)`);
    assert.match(css, new RegExp(`${name}:`), `${name} is not defined in app.css`);
  }
});
