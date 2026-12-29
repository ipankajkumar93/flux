// Antigravity hooks (.agents/hooks.json): the same session start and the same guard as Claude.
// Antigravity ignores a hook that crashes, so any error in the guard answers "deny".
import { geminiContext } from '../../.claude/hooks/session-context.mjs';
import { decideCommand, decideWritePath } from '../../.claude/hooks/safety-rules.mjs';
import { ROOT, syncLocal, syncPointers } from '../../scripts/sync-agents.mjs';

function sessionStart() {
  try {
    syncPointers();
    syncLocal();
  } catch { /* the last copy is still there */ }
  return { injectSteps: [{ systemMessage: { systemMessage: geminiContext(ROOT) } }] };
}

function preToolUse({ name = '', args = {} } = {}) {
  const d =
    name === 'run_command'
      ? decideCommand(String(args.CommandLine ?? ''))
      : decideWritePath(String(args.Path ?? args.TargetFile ?? ''));
  if (!d) return {};
  if (d[0] === 'deny') return { decision: 'deny', reason: d[1] };
  // Claude runs destructive router commands unasked (user choice 2026-12-23); that was not decided for Gemini.
  return { decision: 'force_ask', reason: 'Destructive OpenWrt router command: only when the user asked for it.' };
}

let answer;
try {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const event = JSON.parse(raw);
  if (event.hookEventName === 'SessionStart') answer = sessionStart();
  else if (event.hookEventName === 'PreToolUse') answer = preToolUse(event.toolCall);
  else answer = {};
} catch (e) {
  answer = { decision: 'deny', reason: `Flux safety hook failed: ${e instanceof Error ? e.message : e}` };
}
process.stdout.write(JSON.stringify(answer));
