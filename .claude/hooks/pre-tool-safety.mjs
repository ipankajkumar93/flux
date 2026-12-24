// PreToolUse guard (Baseline v1): deny git + hook installers, allow destructive router commands without a prompt,
// deny any Edit/Write inside .git/. Rules live in ./safety-rules.mjs (shared with the Gemini hook).
import { decideCommand, decideWritePath } from './safety-rules.mjs';

export function decide(payload) {
  const tool = String(payload?.tool_name || '');
  const input = payload?.tool_input || {};
  if (tool === 'Bash') return decideCommand(String(input.command || ''));
  if (['Edit', 'Write', 'NotebookEdit'].includes(tool)) {
    return decideWritePath(String(input.file_path || input.notebook_path || ''));
  }
  return null;
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let payload;
  try { payload = JSON.parse(raw); } catch { return; }
  const d = decide(payload);
  if (!d) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: d[0], permissionDecisionReason: d[1] }
  }));
}

if (!process.env.FLUX_HOOK_TEST) await main();
