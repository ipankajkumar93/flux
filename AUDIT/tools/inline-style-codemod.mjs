// Moves static inline styles (`style="..."` without expressions, on plain elements) to utility classes in
// src/utilities.css. Usage: node AUDIT/tools/inline-style-codemod.mjs [--dry] [files...]
//   A declaration becomes one class (u-mb-16, u-flex, ...). Every utility is !important, because an inline
//   style wins over any rule too, and the file is loaded before app.css, so an !important rule there still wins.
import { parse } from 'svelte/compiler';
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const dry = process.argv.includes('--dry');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const CSS = 'src/utilities.css';
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.svelte') ? [join(d, e.name)] : []));
const files = args.length ? args : walk('src');

const PROP = {
  margin: 'm', 'margin-top': 'mt', 'margin-right': 'mr', 'margin-bottom': 'mb', 'margin-left': 'ml', 'margin-inline': 'mx',
  padding: 'p', 'padding-top': 'pt', 'padding-right': 'pr', 'padding-bottom': 'pb', 'padding-left': 'pl',
  width: 'w', 'min-width': 'min-w', 'max-width': 'max-w', height: 'h', 'min-height': 'min-h', 'max-height': 'max-h',
  gap: 'gap', 'font-size': 'fs', 'font-weight': 'fw', 'line-height': 'lh', 'text-align': 'text', color: 'c', background: 'bg',
  'align-items': 'items', 'justify-content': 'justify', 'align-self': 'self', 'justify-self': 'jself', 'white-space': 'ws',
  'flex-wrap': 'flex', 'flex-direction': 'flex', 'grid-template-columns': 'cols', 'grid-column': 'col', 'border-radius': 'radius',
  'border-top': 'border-top', 'overflow-x': 'ox', 'overflow-y': 'oy', 'overflow-wrap': 'owrap', 'word-break': 'break',
  'text-overflow': 'tov', 'list-style': 'list', 'box-shadow': 'shadow', 'vertical-align': 'va', 'letter-spacing': 'ls', display: ''
};
const slug = (v) =>
  v.replace(/var\(--([\w-]+)\)/g, '$1').replace(/(\d)px\b/g, '$1').replace(/%/g, 'p').replace(/(^|[\s,(])-(?=\d|\.)/g, '$1n')
    .replace(/(^|[^\d])\.(\d)/g, '$10-$2').replace(/(\d)\.(\d)/g, '$1-$2').replace(/#/g, '').replace(/!important/g, '')
    .replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();
const className = (p, v) => 'u-' + [PROP[p] ?? p, slug(v)].filter(Boolean).join('-');

/** "a: b; c: d" -> [[a, b], [c, d]], or null when it holds anything unusual. */
function decls(text) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of text + ';') {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch !== ';' || depth) { cur += ch; continue; }
    const part = cur.trim(); cur = '';
    if (!part) continue;
    const m = /^([a-z-]+)\s*:\s*([^{}]+)$/.exec(part);
    if (!m) return null;
    out.push([m[1], m[2].trim().replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ')]);
  }
  // Later declarations win: drop what a later one (the same property or its shorthand) overrides.
  return out.filter(([p], i) => !out.slice(i + 1).some(([q]) => p === q || p.startsWith(q + '-')));
}

const rules = new Map();
if (existsSync(CSS)) for (const m of readFileSync(CSS, 'utf8').matchAll(/^\.(u-[\w-]+) \{ ([a-z-]+): (.+?) !important; \}$/gm)) rules.set(m[1], [m[2], m[3]]);
let count = 0;
const skipped = [];

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const ast = parse(src, { modern: true, filename: file });
  const edits = [];
  const visit = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    if (n.type === 'RegularElement') one(n);
    for (const [k, v] of Object.entries(n)) if (k !== 'loc' && k !== 'metadata') visit(v);
  };
  const one = (el) => {
    const attr = el.attributes.find((a) => a.type === 'Attribute' && a.name === 'style');
    if (!attr || !Array.isArray(attr.value) || attr.value.some((v) => v.type !== 'Text')) return;
    const where = `${file}:${src.slice(0, attr.start).split('\n').length}`;
    const list = decls(attr.value.map((v) => v.data).join(''));
    if (!list) return void skipped.push(where);
    if (el.attributes.some((a) => a.type === 'SpreadAttribute' || (a.type === 'StyleDirective' && list.some(([p]) => p === a.name)))) return void skipped.push(where);
    const names = list.map(([p, v]) => {
      const c = className(p, v);
      const had = rules.get(c);
      if (had && (had[0] !== p || had[1] !== v)) throw new Error(`${where}: ${c} means "${had.join(': ')}" and "${p}: ${v}"`);
      rules.set(c, [p, v]);
      return c;
    }).join(' ');
    // Remove the attribute with the whitespace before it.
    let from = attr.start;
    while (/\s/.test(src[from - 1])) from--;
    const cls = el.attributes.find((a) => a.type === 'Attribute' && a.name === 'class');
    if (!names) edits.push([from, attr.end, '']);
    else if (!cls) edits.push([attr.start, attr.end, `class="${names}"`]);
    else if (Array.isArray(cls.value)) {
      const raw = src.slice(cls.start, cls.end);
      if (!/^class="[^]*"$/.test(raw)) return void skipped.push(where);
      edits.push([from, attr.end, ''], [cls.end - 1, cls.end - 1, (/\s"$/.test(raw) || raw === 'class=""' ? '' : ' ') + names]);
    } else if (cls.value?.type === 'ExpressionTag') {
      const e = cls.value.expression;
      edits.push([from, attr.end, ''], [cls.start, cls.end, `class="{${src.slice(e.start, e.end)}} ${names}"`]);
    } else return void skipped.push(where);
    count++;
  };
  visit(ast.fragment);
  if (edits.length && !dry) {
    let out = src;
    for (const [a, b, t] of edits.sort((x, y) => y[0] - x[0] || y[1] - x[1])) out = out.slice(0, a) + t + out.slice(b);
    parse(out, { modern: true, filename: file });
    writeFileSync(file, out);
  }
}
// Shorthands first, so that a longhand on the same element wins as it did inline.
const depthOf = (p) => p.split('-').length;
const sorted = [...rules].sort(([a, [p]], [b, [q]]) => depthOf(p) - depthOf(q) || p.localeCompare(q) || a.localeCompare(b, 'en', { numeric: true }));
if (!dry) {
  writeFileSync(CSS, `/* One-declaration utility classes, in place of inline style="...".
   !important because they stand in for inline styles. Loaded before app.css, so its own !important rules win.
   Shorthands come before longhands. For styles used by one component only, prefer a class in that component. */
${sorted.map(([c, [p, v]]) => `.${c} { ${p}: ${v} !important; }`).join('\n')}
`);
}
console.log(`${dry ? '[dry] ' : ''}${count} inline styles, ${rules.size} utilities; skipped ${skipped.length}`);
for (const s of skipped) console.log('  skipped', s);
if (dry) console.log([...rules.keys()].filter((c) => c.length > 26).join('\n'));
