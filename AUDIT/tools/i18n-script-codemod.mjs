// Phase 5, U-X7b: one-off codemod for user-facing strings in script code (the markup pass is i18n-codemod.mjs).
// Usage: node AUDIT/tools/i18n-script-codemod.mjs [--dry]
// Rewrites, in .svelte <script> blocks and src/lib/*.ts (not mocks, not i18n.ts itself):
//   toast('…' | `…${x}…`)                       → toast(tr('area.key', '…{x}…', { x }))
//   error|loadError|err|msg|message = '…' | `…`  → … = tr(…)
//   new Error('…' | `…`)                         → new Error(tr(…))
// String literals that look technical (no spaces, paths, option names) are left alone.
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname, basename } from 'node:path';
import ts from 'typescript';

const DRY = process.argv.includes('--dry');
const SKIP = new Set(['src/lib/i18n.ts', 'src/lib/mockUbus.ts']);
const ASSIGN_NAMES = new Set(['error', 'loadError', 'err', 'msg', 'message', 'saveError', 'formError', 'problem', 'status']);

function walkDir(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walkDir(p, out);
    else if (/\.(svelte|ts)$/.test(p) && !p.endsWith('.d.ts')) out.push(p);
  }
  return out;
}
const areaOf = (file) => {
  const b = basename(file).replace(/\.(svelte|ts)$/, '');
  return b[0].toLowerCase() + b.slice(1);
};
function slugOf(msg) {
  const words = msg.replace(/\{\w+\}/g, ' ').replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 5);
  if (!words.length) return 'text';
  return words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join('');
}
const isNatural = (s) => /\p{L}{2,}/u.test(s) && /\s/.test(s.trim()) && !/^[\w.-]+\/[\w./-]+$/.test(s.trim());
const jsStr = (s) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n') + "'";

// Existing keys from the markup pass and the dictionary, so new keys never collide with a different text.
const keyText = new Map();
for (const f of walkDir('src')) {
  for (const m of readFileSync(f, 'utf8').matchAll(/\btr\('([\w.]+)', '((?:[^'\\]|\\.)*)'/g)) keyText.set(m[1], m[2]);
}
for (const m of readFileSync('src/lib/i18n.ts', 'utf8').matchAll(/^\s*'([\w.]+)':\s*'((?:[^'\\]|\\.)*)'/gm)) keyText.set(m[1], m[2]);
function keyFor(file, msg) {
  const base = `${areaOf(file)}.${slugOf(msg)}`;
  const escaped = jsStr(msg).slice(1, -1);
  let key = base, i = 2;
  while (keyText.has(key) && keyText.get(key) !== escaped) key = base + i++;
  keyText.set(key, escaped);
  return key;
}

/** A string literal or template → [message, vars] or null when it is not user text. */
function messageOf(node, sf) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return isNatural(node.text) && !/[{}]/.test(node.text) ? [node.text, []] : null;
  }
  if (ts.isTemplateExpression(node)) {
    let msg = node.head.text;
    const vars = [];
    const used = new Map();
    for (const span of node.templateSpans) {
      const code = span.expression.getText(sf);
      let name = used.get(code);
      if (!name) {
        let base = (code.match(/([A-Za-z_$][\w$]*)\s*\)?\s*$/)?.[1] ?? 'v').replace(/^\$/, '');
        if (/^(length|size)$/.test(base)) base = 'count';
        if (/^(String|toFixed|toString|join|trim|errorText|message)$/.test(base) || !/^[A-Za-z_]\w*$/.test(base)) base = 'v';
        name = base;
        let n = 2;
        while ([...used.values()].includes(name)) name = base + n++;
        used.set(code, name);
        vars.push([name, code]);
      }
      msg += `{${name}}` + span.literal.text;
    }
    if (/[{}]/.test(msg.replace(/\{\w+\}/g, ''))) return null;
    return isNatural(msg.replace(/\{\w+\}/g, 'x')) ? [msg, vars] : null;
  }
  return null;
}

function transformScript(code, file, offset) {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits = [];
  const consider = (node, loose = false) => {
    const word = loose && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && /^[A-Z][a-z]{2,}[.!…]?$/.test(node.text);
    const m = word ? [node.text, []] : messageOf(node, sf);
    if (!m) return;
    const [msg, vars] = m;
    const varsSrc = vars.length ? `, { ${vars.map(([n, c]) => (n === c ? n : `${n}: ${c}`)).join(', ')} }` : '';
    edits.push({ start: node.getStart(sf) + offset, end: node.getEnd() + offset, text: `tr(${jsStr(keyFor(file, msg))}, ${jsStr(msg)}${varsSrc})` });
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'toast' && node.arguments[0]) consider(node.arguments[0], true);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'errorText' && node.arguments[1]) consider(node.arguments[1], true);
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Error' && node.arguments?.[0]) consider(node.arguments[0]);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left) && ASSIGN_NAMES.has(node.left.text)) {
      const r = node.right;
      if (ts.isConditionalExpression(r)) { consider(r.whenTrue); consider(r.whenFalse); } else consider(r);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  // an edit inside another one (e.g. errorText(e, '…') inside a template) stays as written: the outer edit carries it as a var
  return edits.filter((e) => !edits.some((o) => o !== e && o.start <= e.start && e.end <= o.end));
}

function importLine(file) {
  let rel = relative(dirname(file), 'src/lib/i18n').replace(/\\/g, '/');
  if (!rel.startsWith('.')) rel = './' + rel;
  return `import { tr } from '${rel}';`;
}
const hasTr = (src) => /import\s*\{[^}]*(?<!as\s)\btr\b(?!\s+as)[^}]*\}\s*from\s*'[^']*\/i18n'/.test(src);

let total = 0, files = 0;
for (const f of walkDir('src').sort()) {
  if (SKIP.has(f)) continue;
  const src = readFileSync(f, 'utf8');
  let edits = [];
  let moduleEdits = false;
  if (f.endsWith('.svelte')) {
    for (const m of src.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      const e = transformScript(m[2], f, m.index + m[0].indexOf('>') + 1);
      if (e.length && /\bmodule\b|context=["']module["']/.test(m[1])) moduleEdits = true;
      edits.push(...e);
    }
  } else edits = transformScript(src, f, 0);
  if (!edits.length) continue;
  let out = src;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  if (!hasTr(out)) {
    if (f.endsWith('.svelte')) {
      // a module script cannot see the instance script's imports; the instance script sees the module's
      const m = moduleEdits ? out.match(/<script[^>]*\bmodule\b[^>]*>|<script[^>]*context=["']module["'][^>]*>/) : out.match(/<script(?![^>]*\bmodule\b)(?![^>]*context=["']module["'])[^>]*>/);
      if (m) out = out.slice(0, m.index + m[0].length) + `\n  ${importLine(f)}` + out.slice(m.index + m[0].length);
      else out = `<script lang="ts">\n  ${importLine(f)}\n</script>\n` + out;
    } else {
      // after the leading comment block, before the first import
      const m = out.match(/^import /m);
      const at = m ? m.index : 0;
      out = out.slice(0, at) + importLine(f) + '\n' + out.slice(at);
    }
  }
  total += edits.length;
  files++;
  if (!DRY) writeFileSync(f, out);
}
console.log(`${DRY ? '[dry] ' : ''}${total} strings in ${files} files`);
