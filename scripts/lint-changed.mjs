// Lint ratchet for the "forward, not backward" rule (Baseline v1). No git: the caller names the files.
//
//   node scripts/lint-changed.mjs --backup AUDIT/.backup/U-xxx <file>...
//
// - A file with no copy in the backup folder is NEW: it must have zero ESLint problems and be
//   Prettier-formatted.
// - A file with a backup copy is CHANGED: it may not have more ESLint problems (per rule) than the
//   backup had. Legacy problems are not forced on the author; existing files are never reformatted.
// Exits 1 on any violation and prints only the violations.
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { ESLint } from 'eslint';
import * as prettier from 'prettier';

const args = process.argv.slice(2);
const bIdx = args.indexOf('--backup');
const backupDir = bIdx >= 0 ? args[bIdx + 1] : undefined;
const files = args.filter((_, i) => i !== bIdx && i !== bIdx + 1);
if (!backupDir || !files.length) {
  console.error('usage: node scripts/lint-changed.mjs --backup AUDIT/.backup/U-xxx <file>...');
  process.exit(2);
}

const root = process.cwd();
const eslint = new ESLint({ cwd: root });
const LINTABLE = /\.(ts|js|mjs|svelte)$/;

/** Problem count per rule for some source text, linted as if it lived at `filePath`. */
async function countByRule(text, filePath) {
  const [res] = await eslint.lintText(text, { filePath });
  const counts = new Map();
  for (const m of res?.messages ?? []) counts.set(m.ruleId ?? '(parse)', (counts.get(m.ruleId ?? '(parse)') ?? 0) + 1);
  return { counts, messages: res?.messages ?? [] };
}

let failed = false;
for (const file of files) {
  const rel = relative(root, resolve(file));
  if (!LINTABLE.test(rel) || (await eslint.isPathIgnored(rel))) continue;
  const current = readFileSync(rel, 'utf8');
  const backup = join(backupDir, rel);
  const now = await countByRule(current, rel);

  if (!existsSync(backup)) {
    for (const m of now.messages) {
      console.log(`${rel}:${m.line}:${m.column} new file must be lint-clean: ${m.ruleId ?? 'parse'}: ${m.message}`);
      failed = true;
    }
    const options = { ...(await prettier.resolveConfig(rel)), filepath: rel };
    if (!(await prettier.check(current, options))) {
      console.log(`${rel}: new file is not Prettier-formatted (run: npx prettier --write ${rel})`);
      failed = true;
    }
    continue;
  }

  const before = await countByRule(readFileSync(backup, 'utf8'), rel);
  for (const [rule, n] of now.counts) {
    const was = before.counts.get(rule) ?? 0;
    if (n > was) {
      console.log(`${rel}: ${rule} went from ${was} to ${n} problems`);
      failed = true;
    }
  }
}
process.exit(failed ? 1 : 0);
