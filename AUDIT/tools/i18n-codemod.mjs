// Phase 5, U-X7: one-off codemod that routes user-visible markup text through tr(key, en, vars).
// Usage: node AUDIT/tools/i18n-codemod.mjs [--dry] [files…]   (default: every src/**/*.svelte)
// - Text runs (text + {expressions} between tags) → {tr('area.key', 'Text {var}', { var: expr })}
// - Allow-listed text attributes/props → attr={tr(...)}
// - Technical tokens (paths, option names, single ALL-CAPS words) and <script>/<style>/<pre>/<code>/<textarea> are left alone.
// Keys: "<area>.<slug>", area = file name in lowerCamel; short texts used in 3+ files → "common.<slug>".
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, basename, relative, dirname } from 'node:path';
import { parse } from 'svelte/compiler';

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const listed = args.filter((a) => !a.startsWith('--'));

export const TEXT_ATTRS = new Set([
  'text', 'aria-label', 'title', 'placeholder', 'alt', 'label', 'message', 'confirmLabel', 'cancelLabel', 'prefix',
  'feature', 'then', 'ariaLabel', 'groupLabel', 'ispLabel', 'presetHelp', 'serversLabel', 'serversHelp', 'aria-description'
]);
const SKIP_PARENTS = new Set(['script', 'style', 'pre', 'code', 'textarea', 'svelte:head']);

function svelteFiles(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) svelteFiles(p, out);
    else if (p.endsWith('.svelte')) out.push(p);
  }
  return out;
}

const collapse = (s) => s.replace(/[ \t\r\n\f]+/g, ' ');
export function isTechnical(msg) {
  const m = msg.trim();
  if (!/\p{L}{2,}/u.test(m)) return true; // no word at all
  if (!/\s/.test(m)) {
    if (/[/\\_=@#<>]|^\.|\.\w+$|::|^-/.test(m)) return true; // paths, option names, flags
    if (/^[A-Z0-9.+-]{2,6}$/.test(m)) return true; // DHCP, MTU, CSV, 5G …
    if (/^\{\w+\}$/.test(m)) return true;
  }
  return false;
}

function lowerCamel(s) {
  const words = s.replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 5);
  if (!words.length) return 'text';
  return words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join('');
}
export function slugOf(msg) {
  return lowerCamel(msg.replace(/\{\w+\}/g, ' ')) || 'text';
}
export function areaOf(file) {
  const b = basename(file).replace(/\.(svelte|ts)$/, '');
  return b[0].toLowerCase() + b.slice(1);
}
const jsStr = (s) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/ /g, '\\u00a0') + "'";

/** Collect replacement candidates from one file (no keys yet). */
function collect(src, file) {
  const ast = parse(src, { modern: true });
  const items = [];
  const attrExpr = [];
  const exprSrc = (node) => src.slice(node.start + 1, node.end - 1).trim();
  const varName = (code, used) => {
    let base = code.match(/([A-Za-z_$][\w$]*)\s*$/)?.[1] ?? 'v';
    if (base === 'length' || base === 'size') base = 'count';
    if (/^(length|toFixed|toString|join|trim)$/.test(base) || !/^[A-Za-z_]\w*$/.test(base)) base = 'v';
    let n = base, i = 2;
    while (used.has(n) && used.get(n) !== code) n = base + i++;
    used.set(n, code);
    return n;
  };
  function runToMsg(nodes) {
    const used = new Map(); // name → expr
    let msg = '';
    for (const n of nodes) {
      if (n.type === 'Text') msg += collapse(n.data);
      else {
        const code = exprSrc(n);
        const name = [...used.entries()].find(([, c]) => c === code)?.[0] ?? varName(code, used);
        msg += `{${name}}`;
      }
    }
    return { msg, vars: [...used.entries()] };
  }
  /** String literals a markup expression renders: ternary branches and `||`/`??` fallbacks. */
  function exprLiterals(expr) {
    const out = [];
    const walk = (e) => {
      if (!e) return;
      if (e.type === 'ConditionalExpression') { walk(e.consequent); walk(e.alternate); }
      else if (e.type === 'LogicalExpression' && (e.operator === '||' || e.operator === '??')) { walk(e.left); walk(e.right); }
      else if (e.type === 'Literal' && typeof e.value === 'string' && /\p{L}{2,}/u.test(e.value) && !/[{}]/.test(e.value) && !isTechnical(e.value)) out.push(e);
    };
    walk(expr);
    return out;
  }
  function literalItems(expr) {
    for (const lit of exprLiterals(expr)) items.push({ kind: 'lit', start: lit.start, end: lit.end, msg: lit.value, vars: [] });
  }
  function handleFragment(nodes, skip) {
    if (skip) return;
    let run = [];
    const flush = () => {
      if (!run.length) return;
      const texts = run.filter((n) => n.type === 'Text');
      const decoded = texts.map((n) => n.data).join('');
      if (texts.length && /\p{L}{2,}/u.test(decoded) && !/[{}]/.test(decoded)) {
        // trim the run to its non-whitespace span
        let first = 0, last = run.length - 1;
        const startOf = (n) => (n.type === 'Text' ? n.start + (n.raw.length - n.raw.trimStart().length) : n.start);
        const endOf = (n) => (n.type === 'Text' ? n.end - (n.raw.length - n.raw.trimEnd().length) : n.end);
        while (first <= last && run[first].type === 'Text' && !run[first].raw.trim()) first++;
        while (last >= first && run[last].type === 'Text' && !run[last].raw.trim()) last--;
        const span = run.slice(first, last + 1);
        const { msg, vars } = runToMsg(span);
        const m = msg.trim();
        if (m && !isTechnical(m.replace(/\{\w+\}/g, '').trim() || m)) {
          items.push({ kind: 'text', start: startOf(span[0]), end: endOf(span[span.length - 1]), msg: m, vars });
        }
      }
      run = [];
    };
    for (const n of nodes) {
      if (n.type === 'Text' || n.type === 'ExpressionTag') run.push(n);
      else flush();
    }
    flush();
    for (const n of nodes) if (n.type === 'ExpressionTag') pendingExpr.push(n);
  }
  function visit(n, skip) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach((c) => visit(c, skip));
    const isEl = n.type === 'RegularElement' || n.type === 'SvelteElement';
    const childSkip = skip || (isEl && SKIP_PARENTS.has(n.name)) || n.type === 'SvelteHead';
    if (n.type === 'Fragment') handleFragment(n.nodes, skip);
    if (n.type === 'Attribute' && TEXT_ATTRS.has(n.name) && !skip && n.value && !Array.isArray(n.value) && n.value.type === 'ExpressionTag') attrExpr.push(n.value);
    if (n.type === 'Attribute' && TEXT_ATTRS.has(n.name) && Array.isArray(n.value) && !skip) {
      const texts = n.value.filter((v) => v.type === 'Text');
      const decoded = texts.map((v) => v.data).join('');
      if (texts.length && /\p{L}{2,}/u.test(decoded) && !/[{}]/.test(decoded)) {
        const { msg, vars } = runToMsg(n.value);
        if (!isTechnical(msg.replace(/\{\w+\}/g, '').trim() || msg)) items.push({ kind: 'attr', name: n.name, start: n.start, end: n.end, msg: msg.trim(), vars });
      }
    }
    for (const k in n) {
      if (k === 'metadata' || k === 'parent' || k === 'expression') continue;
      const v = n[k];
      if (v && typeof v === 'object') visit(v, k === 'attributes' ? skip : childSkip);
    }
  }
  const pendingExpr = [];
  visit(ast.fragment, false);
  // Literals inside {expressions} that were not swallowed by a text run (those became {vars}).
  const covered = (n) => items.some((it) => it.kind === 'text' && it.start <= n.start && n.end <= it.end);
  for (const n of pendingExpr) if (!covered(n)) literalItems(n.expression);
  for (const n of attrExpr) literalItems(n.expression);
  return { items, ast };
}

function importLine(file) {
  let rel = relative(dirname(file), 'src/lib/i18n').replace(/\\/g, '/');
  if (!rel.startsWith('.')) rel = './' + rel;
  return `import { tr } from '${rel}';`;
}

function addImport(src, file, ast) {
  if (/import\s*\{[^}]*(?<!as\s)\btr\b(?!\s+as)[^}]*\}\s*from\s*'[^']*lib\/i18n'/.test(src)) return src;
  const line = importLine(file);
  if (ast.instance) {
    // offsets from the AST are stale after the rewrites: find the instance <script> in the new text
    const m = src.match(/<script(?![^>]*\bmodule\b)(?![^>]*context=["']module["'])[^>]*>/);
    if (!m) throw new Error('instance script not found');
    const open = m.index + m[0].length;
    return src.slice(0, open) + `\n  ${line}` + src.slice(open);
  }
  return `<script lang="ts">\n  ${line}\n</script>\n\n` + src;
}

// ---- main ----
const files = (listed.length ? listed : svelteFiles('src')).sort();
// Existing dictionary entries: reuse a key whose English is the same text.
const existing = new Map([...readFileSync('src/lib/i18n.ts', 'utf8').matchAll(/^\s*'([\w.]+)':\s*'((?:[^'\\]|\\.)*)'/gm)].map((m) => [m[1], m[2].replace(/\\(.)/g, '$1')]));
const existingKeys = new Set(existing.keys());
const existingByMsg = new Map([...existing].map(([k, v]) => [v, k]));
const perFile = new Map();
const textFiles = new Map(); // msg → Set(file)
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  const { items, ast } = collect(src, f);
  perFile.set(f, { src, items, ast });
  for (const it of items) {
    if (it.vars.length) continue;
    if (!textFiles.has(it.msg)) textFiles.set(it.msg, new Set());
    textFiles.get(it.msg).add(f);
  }
}
const keyOfMsg = new Map(); // area|msg → key
const msgOfKey = new Map(existingKeys.size ? [...existingKeys].map((k) => [k, null]) : []);
function keyFor(file, msg, vars) {
  const common = !vars.length && msg.split(' ').length <= 3 && (textFiles.get(msg)?.size ?? 0) >= 3;
  const area = common ? 'common' : areaOf(file);
  const memo = `${area}|${msg}`;
  if (keyOfMsg.has(memo)) return keyOfMsg.get(memo);
  if (existingByMsg.has(msg)) return existingByMsg.get(msg);
  const base = `${area}.${slugOf(msg)}`;
  let key = base, i = 2;
  while (msgOfKey.has(key) && msgOfKey.get(key) !== msg) key = base + i++;
  msgOfKey.set(key, msg);
  keyOfMsg.set(memo, key);
  return key;
}

let total = 0, changed = 0;
for (const [f, { src, items, ast }] of perFile) {
  if (!items.length) continue;
  let out = src;
  for (const it of [...items].sort((a, b) => b.start - a.start)) {
    const key = keyFor(f, it.msg, it.vars);
    const varsSrc = it.vars.length ? `, { ${it.vars.map(([n, c]) => (n === c ? n : `${n}: ${c}`)).join(', ')} }` : '';
    const call = `tr(${jsStr(key)}, ${jsStr(it.msg)}${varsSrc})`;
    const rep = it.kind === 'attr' ? `${it.name}={${call}}` : it.kind === 'lit' ? call : `{${call}}`;
    out = out.slice(0, it.start) + rep + out.slice(it.end);
  }
  out = addImport(out, f, ast);
  total += items.length;
  changed++;
  if (!DRY) writeFileSync(f, out);
}
console.log(`${DRY ? '[dry] ' : ''}${total} strings in ${changed} files`);
