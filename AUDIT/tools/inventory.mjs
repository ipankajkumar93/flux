// Inventory extractor: ubus object.method and uci config usage with file:line (src/, excluding mockUbus).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2];
const files = [];
(function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : /\.(ts|svelte|js)$/.test(f) && files.push(p); } })(join(root, 'src'));
const calls = new Map(), uci = new Map(), fileOps = new Map();
const add = (m, k, loc) => { if (!m.has(k)) m.set(k, []); m.get(k).push(loc); };
const reCall = /\bcall(?:<[^>]*>)?\(\s*['"`]([\w.${}+-]+)['"`]\s*(?:\+\s*[\w.]+\s*)?,\s*['"`]([\w-]+)['"`]/g;
const reBatch = /object:\s*['"`]([\w.${}-]+)['"`]\s*,\s*method:\s*['"`]([\w-]+)['"`]/g;
const reUci = /(?:uciGet|uciSet|uciAdd|uciDelete)\(\s*['"`]([\w-]+)['"`]/g;
const reUciParam = /config:\s*['"`]([\w-]+)['"`]/g;
const reFile = /['"`]file['"`]\s*,\s*['"`](exec|read|write|stat|list|remove)['"`][^)]*?(?:path|command):\s*['"`]([^'"`]+)['"`]/g;
for (const f of files) {
  if (f.endsWith('mockUbus.ts')) continue;
  const rel = f.slice(root.length + 1);
  readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    const loc = `${rel}:${i + 1}`;
    for (const m of line.matchAll(reCall)) add(calls, `${m[1]}.${m[2]}`, loc);
    for (const m of line.matchAll(reBatch)) add(calls, `${m[1]}.${m[2]}`, loc);
    for (const m of line.matchAll(reUci)) add(uci, m[1], loc);
    for (const m of line.matchAll(reUciParam)) add(uci, m[1], loc);
    for (const m of line.matchAll(reFile)) add(fileOps, `file.${m[1]} ${m[2]}`, loc);
  });
}
const dump = (title, m) => { console.log(`\n### ${title} (${m.size})`); for (const [k, v] of [...m].sort()) console.log(`| \`${k}\` | ${v.length} | ${v.slice(0, 3).join(', ')}${v.length > 3 ? ', …' : ''} |`); };
dump('ubus object.method', calls); dump('UCI configs', uci); dump('file.* ops (literal paths)', fileOps);
