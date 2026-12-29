// Toasts are filled with the colour of their status; white text stays readable on each (WCAG AA).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync('src/app.css', 'utf8');
const token = (name: string): string => {
  const all = [...css.matchAll(new RegExp(`--${name}:(#[0-9a-f]{6});`, 'g'))];
  assert.equal(all.length, 1, `--${name} is defined once, for both themes`);
  return all[0]![1]!;
};
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test('each toast kind has its own solid fill with readable text', () => {
  const text = luminance(token('on-toast'));
  const fills = ['good', 'crit', 'warn', 'info'].map((k) => token(`toast-${k}`));
  assert.equal(new Set(fills).size, 4);
  for (const f of fills) assert.ok((text + 0.05) / (luminance(f) + 0.05) >= 4.5, `${f} contrast`);
  assert.match(css, /\.toast\{[^}]*background:var\(--toast-good\);color:var\(--on-toast\)/);
  for (const [kind, t] of [
    ['error', 'crit'],
    ['warning', 'warn'],
    ['info', 'info']
  ])
    assert.match(css, new RegExp(`\\.toast-${kind}\\{background:var\\(--toast-${t}\\)\\}`));
});
