import { decideCommand } from '../../.claude/hooks/safety-rules.mjs';

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

async function main() {
  const raw = await readStdin().catch(() => '');
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }

  const event = payload.hookEventName || '';

  if (event === 'SessionStart') {
    const msg = [
      '=== FLUX SESSION START (Baseline v1) ===',
      'NO GIT, ever: the user does all version control. Follow AGENTS.md and GEMINI.md.',
      'Baseline (single source of truth): .claude/skills/openwrt-ui-quality/SKILL.md and its references/.',
      'Run the release check (.claude/skills/openwrt-release-check/SKILL.md) once before changing code or router state,',
      'and read AUDIT/STATE.md first; if a unit is WIP, diff -u it against AUDIT/.backup/<unit>/ before continuing.',
      'Skills in .agents/skills/ point to .claude/skills/<same name>/SKILL.md: read the target file.'
    ].join('\n');

    process.stdout.write(
      JSON.stringify({
        injectSteps: [{ systemMessage: { systemMessage: msg } }]
      })
    );
    return;
  }

  if (event === 'PreToolUse') {
    const toolName = payload?.toolCall?.name || '';
    const cmd = String(payload?.toolCall?.args?.CommandLine || '');
    const d = toolName === 'run_command' && cmd ? decideCommand(cmd) : null;
    // force_ask is the only blocking value this hook has used; a git command is never run unasked.
    process.stdout.write(JSON.stringify(d ? { decision: 'force_ask', reason: d[1] } : {}));
    return;
  }

  process.stdout.write('{}');
}

await main();
