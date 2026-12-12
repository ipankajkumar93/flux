async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

await readStdin().catch(() => '');

process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext:
        '[AGENTS.md & Skills Gate] Before starting implementation on this request: follow `openwrt-task-bootstrap` (confirm OpenWrt target release + notes, check `uci changes`, write Compatibility note + Plan First, await approval for risky network/wireless/firewall/auth/packaging tasks), apply `openwrt-device-agnostic` / `openwrt-ubus-safety` / `flux-frontend-standards` / `flux-code-quality`, and verify via `openwrt-verification-dod`.'
    }
  })
);
