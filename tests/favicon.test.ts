// The page declares its icon (browsers otherwise request /favicon.ico and get a 404), the icon ships
// with the app, and it sits outside /www/flux/assets/, the only folder the upgrade cleanup prunes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

test('index.html links the SVG icon that public/ ships, outside the pruned assets folder', () => {
  const html = readFileSync('index.html', 'utf8');
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\.\/favicon\.svg" \/>/);
  assert.ok(existsSync('public/favicon.svg'));
  // The tab icon is the site's logo mark, byte for byte.
  assert.equal(readFileSync('public/favicon.svg', 'utf8'), readFileSync('site/logo-mark.svg', 'utf8'));
  const svg = readFileSync('public/favicon.svg', 'utf8');
  assert.ok(!/<script|on[a-z]+=|href="http/i.test(svg), 'the icon is plain SVG with no script or external link');
  const cleanup = readFileSync('openwrt/files/etc/uci-defaults/90-flux', 'utf8');
  assert.ok(/\/www\/flux\/assets\/\*/.test(cleanup) && !/\/www\/flux\/\*\.svg|favicon/.test(cleanup));
});

test('the in-app logo symbol (i-flux) draws the site glyph, its cyan dot from the --brand-dot token', () => {
  const sprite = readFileSync('src/components/IconSprite.svelte', 'utf8');
  const sym = /<symbol id="i-flux"[^]*?<\/symbol>/.exec(sprite)?.[0] ?? '';
  const glyph = readFileSync('site/flux-glyph.svg', 'utf8');
  for (const c of ['cx="176" cy="376" r="37"', 'cx="360" cy="136" r="33"', 'cx="312" cy="256" r="31"']) {
    assert.ok(sym.includes(c) && glyph.includes(c), c);
  }
  assert.ok(sym.includes('d="M176 370V204a68 68 0 0168-68h104"') && sym.includes('d="M176 320a64 64 0 0164-64h60"'));
  assert.ok(!/#[0-9a-f]{3,6}\b/i.test(sym) && /u-fill-brand-dot/.test(sym) && /\.u-fill-brand-dot \{ fill: var\(--brand-dot\)/.test(readFileSync('src/utilities.css', 'utf8')));
  assert.match(readFileSync('src/app.css', 'utf8'), /--brand-dot:#22d3ee;/);
});
