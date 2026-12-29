// SessionStart (Baseline v1): short reminder + AUDIT/STATE.md summary + last OPENWRT_NOTES entry.
// Also refreshes what Gemini gets from Claude (scripts/sync-agents.mjs).
import { sessionContext } from './session-context.mjs';

for await (const _ of process.stdin) { /* drain */ }

try {
  const { syncLocal, syncPointers } = await import('../../scripts/sync-agents.mjs');
  syncPointers();
  syncLocal();
} catch { /* Gemini's copy stays as it was; the session goes on */ }

const additionalContext = sessionContext(process.env.CLAUDE_PROJECT_DIR || process.cwd());
process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }));
