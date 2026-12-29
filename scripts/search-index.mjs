// Builds the search index (src/lib/searchIndex.json): the name of every card and sub tab of every page, read from
// the Svelte sources, with the sub tab it is on. Menu and page names come from src/lib/nav.ts.
// Usage: node scripts/search-index.mjs [--check]   (--check: exit 1 when the index is out of date)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { parse } from 'svelte/compiler';

export const INDEX = 'src/lib/searchIndex.json';
const SHELL = 'src/components/Shell.svelte';
/** The Mesh Wi-Fi page is a plugin that writes its own markup, plus one Svelte card. */
const MESH = { plugin: 'public/plugins/mesh/mesh.js', card: 'src/components/mesh/BackhaulPanel.svelte' };

/** Shared parts that say nothing about the page they are on; dialogs are not on the page until they are opened. */
const SKIP = /^(Icon|LuciMap|NotInstalled|ManagedByGateway|Notice|ApSignInNote|LazyScreen)$|(Modal|Dialog|Confirm\w*)$/;
const TITLE_CLASS = /(^|\s)hcard-title(\s|$)/;

const files = new Map();
function load(file) {
  if (!files.has(file)) {
    const ast = parse(readFileSync(file, 'utf8'), { modern: true });
    const imports = {};
    for (const n of ast.instance?.content.body ?? []) {
      if (n.type !== 'ImportDeclaration' || !/^\..*\.svelte$/.test(n.source.value)) continue;
      const local = n.specifiers.find((s) => s.type === 'ImportDefaultSpecifier')?.local.name;
      if (local) imports[local] = relative('.', join(dirname(file), n.source.value));
    }
    files.set(file, { ast, imports, tabs: tabsOf(ast.fragment) });
  }
  return files.get(file);
}

/** The English text of an expression: tr('key', 'text'), a string, or the resting side of a condition (busy ? 'Saving' : 'Save'). */
function exprText(e) {
  if (!e) return null;
  if (e.type === 'CallExpression' && e.callee.name === 'tr' && e.arguments[1]?.type === 'Literal') {
    return { key: e.arguments[0].value, text: e.arguments[1].value };
  }
  if (e.type === 'Literal' && typeof e.value === 'string') return { key: '', text: e.value };
  if (e.type === 'ConditionalExpression') return exprText(e.alternate) ?? exprText(e.consequent);
  if (e.type === 'LogicalExpression') return exprText(e.right);
  if (e.type === 'BinaryExpression' && e.operator === '+') {
    const text = [e.left, e.right].map((x) => exprText(x)?.text ?? '{}').join('');
    return { key: '', text };
  }
  return null;
}
function attrText(node, name) {
  const v = node.attributes?.find((a) => a.type === 'Attribute' && a.name === name)?.value;
  if (!v || v === true) return null;
  const parts = Array.isArray(v) ? v : [v];
  if (parts.length !== 1) return null;
  return parts[0].type === 'Text' ? { key: '', text: parts[0].data } : exprText(parts[0].expression);
}
function classOf(node) {
  const v = node.attributes?.find((a) => a.type === 'Attribute' && a.name === 'class')?.value;
  return Array.isArray(v)
    ? v.map((p) => (p.type === 'Text' ? p.data : ' ')).join('')
    : (exprText(v?.expression)?.text ?? '');
}
/** The expression of `name={…}`. */
function attrExpr(node, name) {
  const v = node.attributes.find((a) => a.type === 'Attribute' && a.name === name)?.value;
  return (Array.isArray(v) ? v[0] : v)?.expression ?? null;
}
const INLINE = new Set(['b', 'strong', 'em', 'i', 'span']);
/** The words written directly in an element (not those of chips, inputs or components inside it). */
function ownText(node) {
  let key = '';
  let parts = 0;
  const walk = (n) =>
    n.fragment.nodes
      .map((c) => {
        if (c.type === 'Text') return c.data;
        // <PrivateNumbers text={tr(…)} /> shows its text as it is, with the numbers blurred while the eye is closed.
        const numbers = c.type === 'Component' && c.name === 'PrivateNumbers' ? attrExpr(c, 'text') : null;
        if (c.type === 'ExpressionTag' || numbers) {
          const t = exprText(numbers ?? c.expression);
          if (!t) return '{}';
          key = t.key;
          parts++;
          return t.text;
        }
        return c.type === 'RegularElement' && INLINE.has(c.name) && !/chip|pill|hint|sub/.test(classOf(c))
          ? walk(c)
          : ' ';
      })
      .join('');
  const text = walk(node).replace(/\s+/g, ' ').trim();
  // Only a text that is one whole message can be looked up in another language.
  return { key: parts === 1 ? key : '', text };
}
/** "Leases ({count})" → "Leases"; other placeholders end the text or become "…". */
export function clean(text) {
  return text
    .replace(/\s*\([^()]*\{[^}]*\}[^()]*\)/g, '')
    .replace(/\{[^}]*\}/g, '…')
    .replace(/^[\s…·:,.+—–‹›]+|[\s…·:,—–‹›]+$/g, '')
    .replace(/\s+/g, ' ');
}

/** `name === 'value'` → [name, value] */
function equals(e) {
  if (e?.type === 'LogicalExpression' && e.operator === '&&') return equals(e.left) ?? equals(e.right);
  return e?.type === 'BinaryExpression' &&
    e.operator === '===' &&
    e.left.type === 'Identifier' &&
    e.right.type === 'Literal'
    ? [e.left.name, e.right.value]
    : null;
}
/** A strip of tabs, not one of choices (seg-inline). */
const isStrip = (n) =>
  n.type === 'RegularElement' && /(^|\s)seg(\s|$)/.test(classOf(n)) && !/seg-inline/.test(classOf(n));
/** Tab strips of a file: { variable: { value: label } }, from <button class:active={tab === 'x'}>Label</button>. */
function tabsOf(root) {
  const tabs = {};
  const walk = (n, strip) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach((c) => walk(c, strip));
    const inStrip = strip || isStrip(n);
    if (inStrip && n.type === 'RegularElement' && n.name === 'button') {
      const eq = equals(n.attributes.find((a) => a.type === 'ClassDirective' && a.name === 'active')?.expression);
      const label = clean(ownText(n).text);
      if (eq && label) (tabs[eq[0]] ??= {})[eq[1]] = label;
    }
    for (const k of ['nodes', 'fragment', 'consequent', 'alternate', 'body', 'fallback']) if (n[k]) walk(n[k], inStrip);
  };
  walk(root, false);
  return tabs;
}

function pageIndex(file) {
  const rows = [];
  const add = (kind, { key, text }, tabs) => {
    // "Sign in to {name}" says what is going on, it is not the name of a card.
    if (kind === 'card' && /\s\{[^}]*\}\??$/.test(text)) return;
    const t = clean(text);
    if (!/\p{L}{3}|\p{Lu}{2}/u.test(t)) return;
    if (rows.some((r) => r.text.toLowerCase() === t.toLowerCase() && r.tabs.join() === tabs.join())) return;
    rows.push({ kind, text: t, key: t === text ? key : '', tabs });
  };

  function component(path, tabs, seen) {
    if (seen.includes(path)) return;
    const { ast, imports, tabs: strips } = load(path);
    const next = [...seen, path];
    const walk = (n, at) => {
      if (Array.isArray(n)) return n.forEach((c) => walk(c, at));
      if (!n) return;
      if (n.type === 'IfBlock') return ifBlock(n, at);
      if (n.type === 'Component') {
        if (SKIP.test(n.name)) return;
        for (const a of ['title', 'heading']) if (attrText(n, a)) add('card', attrText(n, a), at);
        // A router's own page behind Beacons, Manage: its cards are not on screen until one is chosen.
        const inside = n.name === 'ApDetailPage' ? ['@manage'] : at;
        if (imports[n.name] && existsSync(imports[n.name])) component(imports[n.name], inside, next);
        return walk(n.fragment.nodes, at);
      }
      if (n.type === 'RegularElement') {
        if (/dialog/.test(attrText(n, 'role')?.text ?? '')) return;
        if (isStrip(n)) {
          if (at.includes('@manage')) return;
          for (const strip of Object.values(tabsOf(n))) {
            for (const label of Object.values(strip)) add('tab', { key: '', text: label }, [...at, label]);
          }
          return;
        }
        // A title that only repeats which sub tab is open is found as that sub tab.
        const repeats = n.fragment.nodes.some((c) => strips[equals(c.expression?.test)?.[0]]);
        if (/^h[2-6]$/.test(n.name) || TITLE_CLASS.test(classOf(n)))
          return repeats ? undefined : add('card', ownText(n), at);
      }
      for (const k of ['nodes', 'fragment', 'body', 'fallback', 'pending', 'then', 'catch'])
        if (n[k]) walk(n[k].nodes ?? n[k], at);
    };
    /** A branch that is shown only on one tab puts everything in it on that tab. */
    const ifBlock = (n, at, used = { strip: null, values: [] }) => {
      const eq = equals(n.test);
      const strip = (eq && strips[eq[0]]) || null;
      const label = strip?.[eq[1]];
      const on = (tab) => [...at.filter((t) => !strip || !Object.values(strip).includes(t)), tab];
      // Not named, after others were: a tab that is left. '+' = another tab, whichever this router has.
      const left = (u) => {
        if (!u.strip) return at;
        const rest = Object.keys(u.strip).filter((v) => !u.values.includes(v));
        return [...at, rest.length ? u.strip[rest[0]] : '+'];
      };
      walk(n.consequent.nodes, label ? on(label) : left(used));
      if (!n.alternate) return;
      const tested = strip ? { strip, values: [...used.values, eq[1]] } : used;
      const [only] = n.alternate.nodes;
      if (n.alternate.nodes.length === 1 && only.type === 'IfBlock' && only.elseif) return ifBlock(only, at, tested);
      walk(n.alternate.nodes, left(tested));
    };
    walk(ast.fragment.nodes, tabs);
  }
  component(file, [], []);
  if (file.endsWith('/Mesh.svelte')) {
    for (const m of readFileSync(MESH.plugin, 'utf8').matchAll(/<h2>([^<$`]+)/g)) {
      add('card', { key: '', text: m[1].replace(/&amp;/g, '&') }, []);
    }
    component(MESH.card, [], []);
  }
  return rows;
}

/** { page: [[kind, name, key, sub tabs], ...] }, trailing empty columns left out. */
export function buildIndex() {
  const shell = readFileSync(SHELL, 'utf8');
  const pages = { overview: 'src/screens/NetworkMap.svelte' };
  for (const m of shell.matchAll(/^\s+'?([\w-]+)'?: \(\) => import\('\.\.\/(screens\/\w+\.svelte)'\)/gm))
    pages[m[1]] = `src/${m[2]}`;
  const out = {};
  for (const [id, file] of Object.entries(pages)) {
    out[id] = pageIndex(file).map((r) => {
      const row = [r.kind[0], r.text, r.key, r.tabs];
      while (row.at(-1).length === 0) row.pop();
      return row;
    });
  }
  return out;
}

if (process.argv[1]?.endsWith('search-index.mjs')) {
  const index = buildIndex();
  const text = `{\n${Object.entries(index)
    .map(([id, rows]) => `${JSON.stringify(id)}: [\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]`)
    .join(',\n')}\n}\n`;
  const n = Object.values(index).reduce((a, r) => a + r.length, 0);
  if (process.argv.includes('--check')) {
    if (!existsSync(INDEX) || readFileSync(INDEX, 'utf8') !== text) {
      console.error(`search: ${INDEX} is out of date; run npm run i18n:extract`);
      process.exit(1);
    }
    console.log(`search: ${n} entries, index up to date`);
  } else {
    writeFileSync(INDEX, text);
    console.log(`search: wrote ${n} entries to ${INDEX}`);
  }
}
