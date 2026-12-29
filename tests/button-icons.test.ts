// Buttons that refresh, restart, stop, edit or remove always show the same icon next to their words
// (user decision 2026-12-29), in the app and in the add-ons.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ICONS: [RegExp, RegExp][] = [
  [/^(Refresh|Rescan|Re-run|Check for updates|Check OpenWrt releases)\b/, /i-refresh/],
  [/^(Restart|Reboot)\b/, /i-restart/],
  [/^Stop\b/, /i-stop/],
  [/^Edit\b/, /i-edit/],
  [/^(Remove|Delete)\b/, /i-trash|i-x/]
];

/** Every <button> of a component: its opening tag and what is inside. */
function buttons(markup: string): { tag: string; body: string }[] {
  const out: { tag: string; body: string }[] = [];
  for (const m of markup.matchAll(/<button\b/g)) {
    let depth = 0;
    let end = m.index;
    for (; end < markup.length; end++) {
      if (markup[end] === '{') depth++;
      else if (markup[end] === '}') depth--;
      else if (markup[end] === '>' && depth === 0) break;
    }
    out.push({ tag: markup.slice(m.index, end + 1), body: markup.slice(end + 1, markup.indexOf('</button>', end)) });
  }
  return out;
}

const files = (readdirSync('src', { recursive: true }) as string[])
  .filter((f) => f.endsWith('.svelte'))
  .map((f) => join('src', f));

test('refresh, restart, stop, edit and remove buttons carry their icon', () => {
  const missing: string[] = [];
  let seen = 0;
  for (const f of files) {
    for (const { body } of buttons(readFileSync(f, 'utf8'))) {
      for (const [, text = ''] of body.matchAll(/tr\(\s*'[^']+',\s*'([^']*)'/g)) {
        const rule = ICONS.find(([label]) => label.test(text));
        if (!rule) continue;
        seen++;
        if (!rule[1].test(body)) missing.push(`${f}: ${text}`);
      }
    }
  }
  assert.deepEqual(missing, []);
  assert.ok(seen > 60, `the scan still finds the buttons (${seen})`);
});

test('every icon a component names exists in the sprite', () => {
  const sprite = readFileSync('src/components/IconSprite.svelte', 'utf8');
  for (const id of ['i-refresh', 'i-restart', 'i-stop', 'i-edit', 'i-trash'])
    assert.ok(sprite.includes(`id="${id}"`), id);
});

test('Stop is red wherever Restart stands next to it', () => {
  for (const f of ['src/components/lan/LanIfacesTab.svelte', 'src/screens/Services.svelte']) {
    const stops = buttons(readFileSync(f, 'utf8')).filter((b) => /'Stop'/.test(b.body));
    assert.ok(stops.length > 0, f);
    for (const b of stops) assert.match(b.tag, /class="btn sm danger"/, f);
  }
});
