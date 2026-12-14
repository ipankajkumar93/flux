// PreToolUse guard (Baseline v1): deny git + hook installers, ask before destructive router commands,
// deny any Edit/Write inside .git/. Pure decision function exported for testing.
async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

// `git` as a command word: line start or after ; & | ( ` $( , optionally behind env/sudo/command.
const GIT_RE = /(?:^|[;&|(`]|\$\()\s*(?:(?:sudo|env|command|exec|xargs)\s+(?:-\S+\s+)*)?(?:\S*\/)?git(?:\s|$)/m;
const HOOK_INSTALL_RE =
  /\b(husky(\s+install)?|simple-git-hooks|lefthook\s+install|pre-commit\s+install)\b|core\.hooksPath|\.git\/hooks/;
const DESTRUCTIVE_OPENWRT_RE =
  /\b(firstboot|sysupgrade)\b|\buci\s+revert\b|\brm\s+[^\n]*\/etc\/config\/|\bubus\s+call\s+system\s+reboot\b|(?:^|[;&|]\s*|ssh\s+[^\n]*\s)(?:\/sbin\/)?reboot\b/;

export function decide(payload) {
  const tool = String(payload?.tool_name || '');
  const input = payload?.tool_input || {};
  if (tool === 'Bash') {
    const cmd = String(input.command || '');
    if (GIT_RE.test(cmd)) return ['deny', 'NO GIT (Baseline v1): the user does all version control. Use diff -u against AUDIT/.backup/.'];
    if (HOOK_INSTALL_RE.test(cmd)) return ['deny', 'NO GIT (Baseline v1): never install or activate git hooks.'];
    if (DESTRUCTIVE_OPENWRT_RE.test(cmd)) return ['ask', 'Destructive OpenWrt router command: needs explicit user confirmation.'];
  }
  if (['Edit', 'Write', 'NotebookEdit'].includes(tool)) {
    const p = String(input.file_path || input.notebook_path || '');
    if (/(^|\/)\.git(\/|$)/.test(p)) return ['deny', 'NO GIT (Baseline v1): never modify .git/.'];
  }
  return null;
}

async function main() {
  const raw = await readStdin().catch(() => '');
  let payload;
  try { payload = JSON.parse(raw); } catch { return; }
  const d = decide(payload);
  if (!d) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: d[0], permissionDecisionReason: d[1] }
  }));
}

if (!process.env.FLUX_HOOK_TEST) await main();
