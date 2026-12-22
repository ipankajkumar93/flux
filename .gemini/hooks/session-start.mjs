async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

await readStdin().catch(() => '');

const additionalContext = [
  '=== FLUX SESSION START (Baseline v1) ===',
  'NO GIT, ever: the user does all version control. Follow AGENTS.md and GEMINI.md.',
  'Baseline (single source of truth): .claude/skills/openwrt-ui-quality/SKILL.md and its references/.',
  'Run the release check (.claude/skills/openwrt-release-check/SKILL.md) once before changing code or router state,',
  'and read AUDIT/STATE.md first; if a unit is WIP, diff -u it against AUDIT/.backup/<unit>/ before continuing.',
  'Skills in .agents/skills/ point to .claude/skills/<same name>/SKILL.md: read the target file.',
  'Label anything not run or read from the source as UNVERIFIED; finish with the Definition of Done.'
].join('\n');

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext
    }
  })
);
