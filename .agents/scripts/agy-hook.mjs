async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

const DESTRUCTIVE_OPENWRT_RE =
  /\b(firstboot|sysupgrade)\b|\buci\s+revert\b|\brm\s+[^\n]*\/etc\/config\/|\bubus\s+call\s+system\s+reboot\b|(?:^|[;&|]\s*|ssh\s+[^\n]*\s)(?:\/sbin\/)?reboot\b/;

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
      '=== MANDATORY OPENWRT / FLUX SESSION BOOTSTRAP ===',
      'Always obey AGENTS.md (Sections 0-10) and GEMINI.md for every task in this repository.',
      '',
      'Task-Start Protocol:',
      '1. Read and follow skill `openwrt-task-bootstrap` BEFORE modifying code or router state:',
      '   - Determine target OpenWrt release (`ubus call system board` or ask the user; never assume).',
      '   - Check latest and previous stable release notes on openwrt.org (or explicitly report no web access and ask the user).',
      '   - Check `uci changes` before staging any UCI edits.',
      '   - Output the Plan-First checklist (Goal, Files, ubus/UCI touched, Compatibility note, Failure modes, Rollback/recovery, Test plan) and WAIT FOR APPROVAL on risky tasks (network, wireless, firewall, auth, packaging).',
      '2. Activate relevant workspace skills in `.agents/skills/`:',
      '   - `openwrt-device-agnostic` to target standard OpenWrt + LuCI APIs via runtime discovery (never device-specific).',
      '   - `openwrt-ubus-safety` for backend `ubus`/UCI (`src/lib/*`), rollback guards, validation, and `rpcd` ACLs.',
      '   - `flux-frontend-standards` for Svelte UI (`src/screens/*`, `src/components/*`), CSP/offline safety, accessibility, and `<LuciMap>`.',
      '   - `openwrt-verification-dod` before concluding (run `npm run check && npm run build:gz`, verify Definition of Done, label VERIFIED vs UNVERIFIED honestly).'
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
    if (toolName === 'run_command' && cmd && DESTRUCTIVE_OPENWRT_RE.test(cmd)) {
      process.stdout.write(
        JSON.stringify({
          decision: 'force_ask',
          reason:
            'AGENTS.md §1.5: Potentially destructive OpenWrt router command requires explicit user confirmation.'
        })
      );
      return;
    }
    process.stdout.write(JSON.stringify({ decision: 'ask' }));
    return;
  }

  process.stdout.write('{}');
}

await main();
