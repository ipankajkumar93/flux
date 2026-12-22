// Builds the English catalog (src/locales/en.json) from every tr('key', 'English') call in src/ (Phase 5, U-X7).
// Translators copy it to <locale>.json and translate the values; the app falls back to the English in the call.
// Usage: node scripts/i18n-extract.mjs [--check]   (--check: exit 1 when en.json is out of date)
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const CATALOG = 'src/locales/en.json';

function files(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(svelte|ts)$/.test(p)) out.push(p);
  }
  return out;
}

const unescape = (s) =>
  s.replace(/\\u([0-9a-fA-F]{4})|\\(.)/g, (_, hex, c) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : c === 'n' ? '\n' : c
  );

/** key → English, plus every key that is used with two different texts. */
export function extract(root = 'src') {
  const catalog = {};
  const conflicts = [];
  for (const f of files(root).sort()) {
    // Prettier (enforced on new files) wraps long calls over lines and double-quotes text holding an apostrophe.
    for (const m of readFileSync(f, 'utf8').matchAll(/\btr\(\s*'([\w.]+)',\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g)) {
      const [, key, single, double] = m;
      const raw = single ?? double ?? '';
      const text = unescape(raw);
      if (key in catalog && catalog[key] !== text) conflicts.push(`${key}: "${catalog[key]}" vs "${text}" (${f})`);
      else catalog[key] = text;
    }
  }
  // the keyed dictionary in i18n.ts (used through t(key)) belongs to the same catalog
  for (const m of readFileSync(join(root, 'lib/i18n.ts'), 'utf8').matchAll(/^\s*'([\w.]+)':\s*'((?:[^'\\]|\\.)*)'/gm)) {
    const [, key, raw] = m;
    const text = unescape(raw);
    if (key in catalog && catalog[key] !== text) conflicts.push(`${key}: "${catalog[key]}" vs "${text}" (i18n.ts)`);
    else catalog[key] = text;
  }
  const sorted = Object.fromEntries(
    Object.keys(catalog)
      .sort()
      .map((k) => [k, catalog[k]])
  );
  return { catalog: sorted, conflicts };
}

if (process.argv[1] && process.argv[1].endsWith('i18n-extract.mjs')) {
  const { catalog, conflicts } = extract();
  if (conflicts.length) {
    console.error(`i18n: ${conflicts.length} key(s) used with different English texts:\n  ${conflicts.join('\n  ')}`);
    process.exit(1);
  }
  const text = JSON.stringify(catalog, null, 2) + '\n';
  if (process.argv.includes('--check')) {
    if (!existsSync(CATALOG) || readFileSync(CATALOG, 'utf8') !== text) {
      console.error(`i18n: ${CATALOG} is out of date; run npm run i18n:extract`);
      process.exit(1);
    }
    console.log(`i18n: ${Object.keys(catalog).length} keys, catalog up to date`);
  } else {
    writeFileSync(CATALOG, text);
    console.log(`i18n: wrote ${Object.keys(catalog).length} keys to ${CATALOG}`);
  }
}
