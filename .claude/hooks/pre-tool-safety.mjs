async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

const DESTRUCTIVE_OPENWRT_RE =
  /\b(firstboot|sysupgrade)\b|\buci\s+revert\b|\brm\s+[^\n]*\/etc\/config\/|\bubus\s+call\s+system\s+reboot\b|(?:^|[;&|]\s*|ssh\s+[^\n]*\s)(?:\/sbin\/)?reboot\b/;

async function main() {
  const raw = await readStdin().catch(() => '');
  if (!raw.trim()) return;

  let payload = {};
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }

  const cmd = String(payload?.tool_input?.command || '');
  if (cmd && DESTRUCTIVE_OPENWRT_RE.test(cmd)) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'ask',
          permissionDecisionReason:
            'AGENTS.md §1.5: Potentially destructive OpenWrt router command requires explicit user confirmation.'
        }
      })
    );
  }
}

await main();
