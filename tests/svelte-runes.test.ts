// U-RUNES: every component uses the Svelte 5 syntax. The compiler's own check: in runes mode, `export let`,
// `$:` and mixed event syntax are errors; `on:` and slots alone would still compile, so they are looked for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { parse } from 'svelte/compiler';

const files = (readdirSync('src', { recursive: true }) as string[])
  .filter((f) => f.endsWith('.svelte'))
  .map((f) => `src/${f}`);

test('no component uses the old Svelte syntax or the legacy helpers', () => {
  const found: string[] = [];
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    if (/svelte\/legacy|createEventDispatcher|^\s*export let |^\s*\$: /m.test(src)) found.push(`${file}: script`);
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!n || typeof n !== 'object') return;
      const node = n as { type?: string; name?: string };
      const legacy = ['OnDirective', 'SlotElement', 'SvelteFragment', 'SvelteComponent', 'SvelteSelf'];
      if (legacy.includes(node.type ?? '')) found.push(`${file}: ${node.type}`);
      if (node.type === 'Attribute' && node.name === 'slot') found.push(`${file}: slot=`);
      Object.values(n).forEach(walk);
    };
    walk(parse(src, { modern: true, filename: file }).fragment);
  }
  assert.deepEqual(found, []);
});
