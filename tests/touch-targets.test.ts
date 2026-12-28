// U-X3 (Phase 5): touch targets. ≥24 px everywhere (WCAG 2.2 AA 2.5.8), ≥44 px on touch screens.
// Measured in the browser by AUDIT/tools/ux-audit.js; these checks keep the CSS and markup rules in place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync('src/app.css', 'utf8');
const coarseStart = css.indexOf('@media (pointer:coarse){', css.indexOf('Touch targets (Phase 5, U-X3)'));
const coarse = css.slice(coarseStart, css.indexOf('\n}', coarseStart));

function svelteFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) svelteFiles(p, out);
    else if (e.endsWith('.svelte')) out.push(p);
  }
  return out;
}

test('small icon controls get a ≥24 px hit area (44 px on touch) without changing layout', () => {
  for (const cls of ['.help', '.nav-foot a', '.ti-x', '.chip-x', '.renamebtn', '.fw-toggle', '.ifname']) {
    assert.ok(css.includes(`${cls}::after`), `${cls}::after hit area`);
  }
  assert.match(css, /width:max\(100%,var\(--hit,24px\)\);height:max\(100%,var\(--hit,24px\)\)/);
  assert.match(coarse, /\{--hit:44px\}/);
  assert.doesNotMatch(css, /\.field-btn[^{]*\{position:relative\}/, '.field-btn must stay absolutely positioned');
});

test('on touch screens the shared controls are at least 44 px', () => {
  assert.ok(coarseStart > 0, 'pointer:coarse block present');
  for (const rule of [
    /\.btn,\.btn\.sm,\.tbtn,\.dev-btn,\.mode-btn\{min-height:44px\}/,
    /\.tbtn,\.icbtn,\.topbar \.icbtn,\.hamburger\{min-width:44px;flex-shrink:0\}/,
    /\.nav-item\{min-height:44px\}/,
    /\.seg button\{min-height:44px\}/,
    /\.toggle\{height:44px\}/,
    /\.adv summary\{min-height:44px\}/,
    /select\{min-height:44px\}/,
    /\.cbhit\{min-width:44px;min-height:44px\}/
  ]) {
    assert.match(coarse, rule);
  }
});

test('every checkbox and radio sits inside a <label> (the label is the target)', () => {
  const bare: string[] = [];
  for (const f of svelteFiles('src')) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/<input\b[^>]*type="(checkbox|radio)"/g)) {
      const before = s.slice(0, m.index);
      if (before.lastIndexOf('<label') <= before.lastIndexOf('</label>'))
        bare.push(`${f}:${before.split('\n').length}`);
    }
  }
  assert.deepEqual(bare, []);
});

test('usage chart bars are at least 24 px wide', () => {
  assert.match(readFileSync('src/components/RateBars.svelte', 'utf8'), /\.dense \.bar-wrap \{[^}]*min-width: 24px;/);
});

test('U-X3a: every control with an ::after hit area stays its containing block', () => {
  // A component style with `all: unset` resets position to static; the ::after then sized to the
  // nearest positioned ancestor (the topbar) and swallowed clicks on Search, theme and Logout.
  const listed = css.match(/\n([^\n{]*)\{position:relative\} \/\* \.field-btn/)![1]!.split(',');
  const offenders: string[] = [];
  for (const f of svelteFiles('src')) {
    const s = readFileSync(f, 'utf8');
    for (const sel of listed) {
      const cls = sel.trim().replace(/^a\./, '.');
      for (const m of s.matchAll(new RegExp(`\\${cls.replace(/ /g, ' ')}\\s*\\{([^}]*)\\}`, 'g'))) {
        const body = m[1]!;
        if (/all:\s*unset|position:\s*static/.test(body) && !/position:\s*(relative|absolute)/.test(body))
          offenders.push(`${f}: ${cls}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test('read-only row inline action (Public IP "Look up"): compact, centred, 24 px with 44 px touch hit area', () => {
  const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.btn\.fact-btn\{height:24px;min-width:0;[^}]*font-size:12px/);
  assert.match(css, /,\.fact-btn::after\{/, 'shares the ::after hit-area rule');
  assert.match(css, /@media \(pointer:coarse\)\{\s*[^{]*\.fact-btn\{--hit:44px\}/);
  for (const f of ['src/components/wan/WanLiveStatus.svelte', 'src/components/overview/OverviewDetail.svelte']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.match(src, /<button\s+class="btn sm fact-btn"[^>]*onclick=\{lookupPublicIp\}/, f);
  }
});

test('read-only details use Facts.svelte: the old grey box with tag pills is gone', () => {
  const root = new URL('../src/', import.meta.url);
  const old = (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => /\.(svelte|css|ts)$/.test(f))
    .filter((f) => /[\s".]ro-(box|row|tag|val|sub|err)\b/.test(readFileSync(new URL(f, root), 'utf8')));
  assert.deepEqual(old, []);
});

test('pages start with their title: no menu name line above it, add-on pages included', () => {
  const old = ['../src/', '../public/plugins/'].flatMap((dir) => {
    const root = new URL(dir, import.meta.url);
    return (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => /\.(svelte|js)$/.test(f))
      .filter((f) => /breadcrumb/.test(readFileSync(new URL(f, root), 'utf8')));
  });
  assert.deepEqual(old, []);
  const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.page-head \.breadcrumb\{display:none\}/, 'older add-ons');
});
