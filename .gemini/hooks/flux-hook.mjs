// Gemini CLI hooks (.gemini/settings.json): the same session start and the same guard as Claude.
import { geminiContext } from '../../.claude/hooks/session-context.mjs';
import { decideCommand, decideWritePath } from '../../.claude/hooks/safety-rules.mjs';
import { ROOT, syncLocal, syncPointers } from '../../scripts/sync-agents.mjs';

function sessionStart() {
  try {
    syncPointers();
    syncLocal();
  } catch { /* the last copy is still there */ }
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: geminiContext(ROOT) } };
}

function beforeTool(tool, input = {}) {
  const d = tool === 'run_shell_command' ? decideCommand(String(input.command ?? '')) : decideWritePath(String(input.file_path ?? ''));
  // No answer = Gemini CLI's own question, also for destructive router commands (it has no "ask" here).
  return d?.[0] === 'deny' ? { decision: 'deny', reason: d[1] } : {};
}

let answer;
try {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const event = JSON.parse(raw);
  if (event.hook_event_name === 'SessionStart') answer = sessionStart();
  else if (event.hook_event_name === 'BeforeTool') answer = beforeTool(event.tool_name, event.tool_input);
  else answer = {};
} catch (e) {
  answer = { decision: 'deny', reason: `Flux safety hook failed: ${e instanceof Error ? e.message : e}` };
}
process.stdout.write(JSON.stringify(answer));
