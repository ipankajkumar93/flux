// What an agent is told when a session starts: shared by Claude (session-start.mjs), Gemini CLI
// (.gemini/hooks/flux-hook.mjs) and Antigravity (.agents/scripts/agy-hook.mjs).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const GEMINI_NOTES = 'AUDIT/SHARED/notes-from-gemini';

export function sessionContext(root) {
  const read = (rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null);
  const notes = read('AUDIT/OPENWRT_NOTES.md');
  const lastNote =
    notes === null
      ? '(AUDIT/OPENWRT_NOTES.md missing — create it during the release check)'
      : (notes.split('\n').filter((l) => l.startsWith('## ')).at(-1) ?? '(no entries yet)');
  const state = read('AUDIT/STATE.md')?.split('\n').slice(0, 25).join('\n') ?? '(AUDIT/STATE.md missing — create it)';
  const lines = [
    '=== FLUX SESSION START (Baseline v1) ===',
    'NO GIT. Baseline skill: openwrt-ui-quality. Run openwrt-release-check once before changing code/router state.',
    `Last recorded OpenWrt notes entry: ${lastNote}`,
    'AUDIT/STATE.md (top 25 lines) — if a unit is WIP, diff -u it against AUDIT/.backup/<unit>/ first:',
    state
  ];
  if (existsSync(join(root, 'AUDIT/GEMINI-HANDOVER.md')))
    lines.push('Hardware test (status, next step, order, how to run): AUDIT/GEMINI-HANDOVER.md. "Continue the hardware test" = follow it.');
  const dir = join(root, GEMINI_NOTES);
  const fromGemini = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')) : [];
  if (fromGemini.length) lines.push(`Notes written by Gemini, read them (${GEMINI_NOTES}/): ${fromGemini.join(', ')}`);
  return lines.join('\n');
}

/** Gemini also gets the rules' location and the index of Claude's notes, which Claude loads by itself. */
export function geminiContext(root) {
  const index = join(root, 'AUDIT/SHARED/memory/MEMORY.md');
  return [
    sessionContext(root),
    'Follow CLAUDE.md in full (GEMINI.md says how its words map to your tools). Skills: .claude/skills/<name>/SKILL.md.',
    ...(existsSync(index)
      ? ['The user\'s decisions so far (AUDIT/SHARED/memory/, open the file before work it touches):', readFileSync(index, 'utf8')]
      : [])
  ].join('\n');
}
