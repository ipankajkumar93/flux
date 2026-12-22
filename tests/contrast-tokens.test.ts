// U-X1 (Phase 5): status text tokens meet WCAG 2.2 AA (4.5:1) on every surface in both themes,
// and status text uses the -text tokens, not the brighter fill colours (which measured 2.9–4.2:1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync('src/app.css', 'utf8');

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector}{`);
  assert.ok(start >= 0, `missing ${selector} block`);
  const body = css.slice(start + selector.length + 1, css.indexOf('\n}', start));
  const vars: Record<string, string> = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) vars[m[1]!] = m[2]!.trim();
  return vars;
}

const light = block(':root');
const dark = { ...light, ...block(':root[data-theme="dark"]') };

function resolve(vars: Record<string, string>, name: string): string {
  let v = vars[name];
  for (let i = 0; v && i < 5; i++) {
    const ref = v.match(/^var\(--([a-z0-9-]+)\)$/);
    if (!ref) break;
    v = vars[ref[1]!];
  }
  assert.match(v ?? '', /^#[0-9a-f]{6}$/i, `--${name} should resolve to a hex colour`);
  return v!;
}

function luminance(hex: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = ch.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [
    number,
    number,
    number
  ];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

for (const [theme, vars] of [
  ['light', light],
  ['dark', dark]
] as const) {
  test(`${theme}: status text tokens reach 4.5:1 on every surface and their soft chip background`, () => {
    for (const s of ['good', 'warn', 'crit']) {
      const fg = resolve(vars, `${s}-text`);
      for (const bg of ['bg', 'panel', 'panel-2', 'rail', 'topbar', `${s}-soft`]) {
        const r = ratio(fg, resolve(vars, bg));
        assert.ok(r >= 4.5, `${theme} --${s}-text on --${bg}: ${r.toFixed(2)}:1`);
      }
    }
    const dl = resolve(vars, 'rate-down-text');
    assert.ok(ratio(dl, resolve(vars, 'panel')) >= 4.5, `${theme} --rate-down-text on --panel`);
  });
}

test('dark notification badge text reaches 4.5:1 on --crit', () => {
  assert.ok(ratio(resolve(dark, 'on-crit'), resolve(dark, 'crit')) >= 4.5);
});

test('status text uses the -text tokens, never the fill colour', () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(svelte|css)$/.test(e)) files.push(p);
    }
  };
  walk('src');
  const bad = files.flatMap((f) =>
    [...readFileSync(f, 'utf8').matchAll(/(?:^|[;{ "'])color: *var\(--(good|warn|crit|rate-down)\)/gm)].map(
      (m) => `${f}: ${m[0].trim()}`
    )
  );
  assert.deepEqual(bad, []);
});
