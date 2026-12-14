// SessionStart (Baseline v1): short reminder + AUDIT/STATE.md summary + last OPENWRT_NOTES entry.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

for await (const _ of process.stdin) { /* drain */ }

const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const head = (rel, n) => {
  const p = join(root, rel);
  if (!existsSync(p)) return `(${rel} missing — create it)`;
  return readFileSync(p, 'utf8').split('\n').slice(0, n).join('\n');
};
const lastNotesHeading = (() => {
  const p = join(root, 'AUDIT/OPENWRT_NOTES.md');
  if (!existsSync(p)) return '(AUDIT/OPENWRT_NOTES.md missing — create it during the release check)';
  const hs = readFileSync(p, 'utf8').split('\n').filter((l) => l.startsWith('## '));
  return hs.at(-1) ?? '(no entries yet)';
})();

const additionalContext = [
  '=== FLUX SESSION START (Baseline v1) ===',
  'NO GIT. Baseline skill: openwrt-ui-quality. Run openwrt-release-check once before changing code/router state.',
  `Last recorded OpenWrt notes entry: ${lastNotesHeading}`,
  'AUDIT/STATE.md (top 25 lines) — if a unit is WIP, diff -u it against AUDIT/.backup/<unit>/ first:',
  head('AUDIT/STATE.md', 25)
].join('\n');

process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }));
