// Shared tool-safety rules (Baseline v1). Imported by the Claude PreToolUse hook
// (.claude/hooks/pre-tool-safety.mjs) and the Gemini hook (.agents/scripts/agy-hook.mjs),
// so both agents enforce the same rules from one place.

// `git` as a command word: line start or after ; & | ( ` $( , optionally behind sudo/env/command/exec/xargs.
const GIT_RE = /(?:^|[;&|(`]|\$\()\s*(?:(?:sudo|env|command|exec|xargs)\s+(?:-\S+\s+)*)?(?:\S*\/)?git(?:\s|$)/m;
const HOOK_INSTALL_RE =
  /\b(husky(\s+install)?|simple-git-hooks|lefthook\s+install|pre-commit\s+install)\b|core\.hooksPath|\.git\/hooks/;
const DESTRUCTIVE_OPENWRT_RE =
  /\b(firstboot|sysupgrade)\b|\buci\s+revert\b|\brm\s+[^\n]*\/etc\/config\/|\bubus\s+call\s+system\s+reboot\b|(?:^|[;&|]\s*|ssh\s+[^\n]*\s)(?:\/sbin\/)?reboot\b/;

/** Shell command → ['deny' | 'ask', reason] or null when allowed. */
export function decideCommand(cmd) {
  if (GIT_RE.test(cmd)) return ['deny', 'NO GIT (Baseline v1): the user does all version control. Use diff -u against AUDIT/.backup/.'];
  if (HOOK_INSTALL_RE.test(cmd)) return ['deny', 'NO GIT (Baseline v1): never install or activate git hooks.'];
  if (DESTRUCTIVE_OPENWRT_RE.test(cmd)) return ['ask', 'Destructive OpenWrt router command: needs explicit user confirmation.'];
  return null;
}

/** File path about to be written → ['deny', reason] or null. */
export function decideWritePath(p) {
  return /(^|\/)\.git(\/|$)/.test(p) ? ['deny', 'NO GIT (Baseline v1): never modify .git/.'] : null;
}
