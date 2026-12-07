async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

await readStdin().catch(() => '');

const additionalContext = [
  '=== MANDATORY OPENWRT / FLUX SESSION BOOTSTRAP ===',
  'Always follow AGENTS.md (Sections 0-10) and GEMINI.md at the start of every task.',
  '',
  '1. Activate `openwrt-task-bootstrap` BEFORE modifying code or router config:',
  '   - Determine target OpenWrt release (`ubus call system board` or ask the user; never assume).',
  '   - Check latest and previous stable release notes on openwrt.org (or explicitly state missing web access and ask the user).',
  '   - Inspect `uci changes` before staging edits.',
  '   - Output the Plan-First block and wait for approval on risky tasks (network, wireless, firewall, auth, packaging).',
  '2. Activate domain skills from `.agents/skills/`: `openwrt-device-agnostic`, `openwrt-ubus-safety`, `flux-frontend-standards`, `openwrt-verification-dod`.',
  '3. Label unverified facts/commands as UNVERIFIED and report Definition of Done honestly.'
].join('\n');

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext
    }
  })
);
