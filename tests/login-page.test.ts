// U-LOGIN: the icons beside the four points on the sign-in page look like the main menu's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nav } from '../src/lib/nav';

test('login points use the menu icon style, and the menu colour where the menu has the same icon', () => {
  const src = readFileSync('src/components/Login.svelte', 'utf8');
  const points = [...src.matchAll(/class="nav-ic auth-point-ic tone-(\w+)" aria-hidden="true"><Icon name="(i-\w+)"/g)];
  assert.equal(points.length, 4);
  assert.equal(new Set(points.map((p) => p[1])).size, 4, 'four different colours');
  const menu = new Map(nav.flatMap((g) => g.items).map((i) => [i.icon, i.tone]));
  const shared = points.filter((p) => menu.has(p[2] ?? ''));
  assert.deepEqual(
    shared.map((p) => p[2]),
    ['i-shield', 'i-beacon']
  );
  for (const [, tone, icon] of shared) assert.equal(tone, menu.get(icon ?? ''), icon);
});
