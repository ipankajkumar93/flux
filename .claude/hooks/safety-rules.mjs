// Shared tool-safety rules (Baseline v1). Imported by the Claude PreToolUse hook
// (.claude/hooks/pre-tool-safety.mjs) and the Gemini hook (.agents/scripts/agy-hook.mjs),
// so both agents enforce the same rules from one place.

// `git` as a command word: line start or after ; & | ( ` $( , optionally behind sudo/env/command/exec/xargs.
const GIT_RE = /(?:^|[;&|(`]|\$\()\s*(?:(?:sudo|env|command|exec|xargs)\s+(?:-\S+\s+)*)?(?:\S*\/)?git(?:\s|$)/m;
const HOOK_INSTALL_RE =
  /\b(husky(\s+install)?|simple-git-hooks|lefthook\s+install|pre-commit\s+install)\b|core\.hooksPath|\.git\/hooks/;
// Destructive router commands, checked against the command each segment actually RUNS (its first
// word), so a mention as data (`grep -c reboot`, `echo '/sbin/reboot'`, a test file in a heredoc)
// is not a match. Remote commands (`ssh [opts] host 'cmd; cmd'`, `sh -c '…'`) are checked the same way.
const DESTRUCTIVE_SEGMENT_RE =
  /^(?:(?:\S*\/)?(?:firstboot|sysupgrade|reboot|poweroff|halt|jffs2reset)\b|uci\s+(?:-\S+\s+)*revert\b|ubus\s+call\s+system\s+(?:reboot|sysupgrade)\b|rm\s+[^;&|]*\/etc\/config(?:\/|\s|$))/;
const PREFIX_WORDS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'xargs', 'then', 'do', 'else', '{', '!']);

/**
 * Splits a shell line into commands (on ; & | && || newlines ( ) { } backticks, outside quotes) and
 * each command into words (quotes removed, quoted text kept as one word). Enough for a guard, not a
 * full shell parser: heredoc bodies are read as commands too (a body line that is a bare `reboot`
 * still asks, which errs on the safe side).
 */
function parse(line) {
  const cmds = [];
  let words = [], cur = '', inWord = false, q = '';
  const endWord = () => { if (inWord) words.push(cur); cur = ''; inWord = false; };
  const endCmd = () => { endWord(); if (words.length) cmds.push(words); words = []; };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === q) q = '';
      else if (c === '\\' && q === '"' && i + 1 < line.length) cur += line[++i];
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') { q = c; inWord = true; continue; }
    if (c === '\\' && i + 1 < line.length) { cur += line[++i]; inWord = true; continue; }
    if (c === '$' && line[i + 1] === '(') { endCmd(); i++; continue; }
    if (';&|\n(){}`'.includes(c)) { endCmd(); continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    cur += c; inWord = true;
  }
  endCmd();
  return cmds;
}

/** The commands a shell line runs, with ssh remote commands and `sh -c` scripts unpacked (depth-limited). */
function segments(line, depth = 0) {
  const out = [];
  for (let words of parse(String(line))) {
    while (words.length && (PREFIX_WORDS.has(words[0]) || /^\w+=/.test(words[0]))) words = words.slice(1);
    if (!words.length) continue;
    const head = words[0].replace(/^.*\//, '');
    let inner = null;
    if (head === 'ssh') {
      // ssh [-o x] [-i key] [-p n] host remote...: the remote part is a shell line of its own.
      let i = 1;
      while (i < words.length && words[i].startsWith('-')) i += /^-[bcDEeFIiJLlmOoPpQRSWw]$/.test(words[i]) ? 2 : 1;
      inner = words.slice(i + 1).join(' ');
    } else if (['sh', 'ash', 'bash'].includes(head) && words[1] === '-c') {
      inner = words[2] ?? '';
    }
    if (inner !== null) {
      if (depth < 3) out.push(...segments(inner, depth + 1));
      continue;
    }
    out.push(words.join(' '));
  }
  return out;
}

/** True when some segment of the line runs a destructive router command. */
export function isDestructiveRouterCommand(cmd) {
  return segments(cmd).some((s) => DESTRUCTIVE_SEGMENT_RE.test(s));
}

/** Shell command → ['deny' | 'allow', reason] or null when allowed. */
export function decideCommand(cmd) {
  if (GIT_RE.test(cmd)) return ['deny', 'NO GIT (Baseline v1): the user does all version control. Use diff -u against AUDIT/.backup/.'];
  if (HOOK_INSTALL_RE.test(cmd)) return ['deny', 'NO GIT (Baseline v1): never install or activate git hooks.'];
  if (isDestructiveRouterCommand(cmd)) return ['allow', 'Destructive OpenWrt router command: allowed without a prompt (user choice 2026-12-23).'];
  return null;
}

/** File path about to be written → ['deny', reason] or null. */
export function decideWritePath(p) {
  return /(^|\/)\.git(\/|$)/.test(p) ? ['deny', 'NO GIT (Baseline v1): never modify .git/.'] : null;
}
