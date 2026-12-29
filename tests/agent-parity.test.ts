// Gemini follows what Claude follows: one set of rules, the same guard, pointers that cannot go stale.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pointers, syncLocal } from '../scripts/sync-agents.mjs';

const read = (f: string) => readFileSync(f, 'utf8');
const vcs = 'gi' + 't status'; // built so this file's own text holds no bare command

function run(script: string, input: unknown): Record<string, unknown> {
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  const r = spawnSync('node', [script], { input: text, encoding: 'utf8', env: { ...process.env, HOME: tmpdir() } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout) as Record<string, unknown>;
}

test('every Claude skill, command and agent has a current pointer for Gemini', () => {
  const want: Record<string, string> = pointers();
  for (const name of readdirSync('.claude/skills')) assert.ok(`.agents/skills/${name}/SKILL.md` in want, name);
  for (const [path, text] of Object.entries(want)) {
    assert.match(text, /\ndescription: *\S/, path);
    assert.ok(existsSync(path) && read(path) === text, `${path} is out of date: run node scripts/sync-agents.mjs`);
  }
});

test('GEMINI.md includes the rules themselves, for Gemini CLI and for Antigravity', () => {
  assert.match(read('GEMINI.md'), /^@\.\/CLAUDE\.md$/m);
  assert.match(read('GEMINI.md'), /^@\[[^\]]+\]\(CLAUDE\.md\)$/m);
  assert.match(read('AGENTS.md'), /Read `CLAUDE\.md` first/);
  for (const [, f] of read('GEMINI.md').matchAll(/`(\.claude\/[^`<X]+\.md)`/g)) assert.ok(existsSync(f!), f);
  assert.ok(
    Buffer.byteLength(read('GEMINI.md') + read('CLAUDE.md')) < 24_000,
    'Antigravity cuts a rule file at 24,000 bytes'
  );
});

test('Antigravity: same guard as Claude, and it stays closed when it fails', () => {
  const hook = '.agents/scripts/agy-hook.mjs';
  const call = (name: string, args: object) =>
    run(hook, { hookEventName: 'PreToolUse', toolCall: { name, args } }).decision;
  assert.equal(call('run_command', { CommandLine: vcs }), 'deny');
  assert.equal(call('write_file', { Path: '/x/.git/config' }), 'deny');
  assert.equal(call('run_command', { CommandLine: 'ssh root@r reboot' }), 'force_ask');
  assert.equal(call('run_command', { CommandLine: 'npm test' }), undefined);
  assert.equal(call('edit_file', { Path: 'src/app.css' }), undefined);
  assert.equal(run(hook, 'not json').decision, 'deny');
  const matcher = JSON.parse(read('.agents/hooks.json'))['openwrt-safety-gate'].PreToolUse[0].matcher as string;
  for (const tool of ['run_command', 'write_file', 'edit_file']) assert.match(tool, new RegExp(`^(?:${matcher})$`));
});

test('Gemini CLI: same guard as Claude', () => {
  const hook = '.gemini/hooks/flux-hook.mjs';
  const call = (tool_name: string, tool_input: object) =>
    run(hook, { hook_event_name: 'BeforeTool', tool_name, tool_input }).decision;
  assert.equal(call('run_shell_command', { command: vcs }), 'deny');
  assert.equal(call('replace', { file_path: '.git/config' }), 'deny');
  assert.equal(call('run_shell_command', { command: 'npm test' }), undefined);
  assert.equal(run(hook, '').decision, 'deny');
  const { hooks } = JSON.parse(read('.gemini/settings.json'));
  assert.equal(hooks.SessionStart[0].matcher, undefined, 'a session matcher is an exact word, a list never matches');
  for (const tool of ['run_shell_command', 'write_file', 'replace'])
    assert.match(tool, new RegExp(`^(?:${hooks.BeforeTool[0].matcher})$`));
});

test('all three agents are told the same at session start', () => {
  const claude = (run('.claude/hooks/session-start.mjs', {}).hookSpecificOutput as { additionalContext: string })
    .additionalContext;
  const cli = (
    run('.gemini/hooks/flux-hook.mjs', { hook_event_name: 'SessionStart' }).hookSpecificOutput as {
      additionalContext: string;
    }
  ).additionalContext;
  const agy = run('.agents/scripts/agy-hook.mjs', { hookEventName: 'SessionStart' }) as {
    injectSteps: { systemMessage: { systemMessage: string } }[];
  };
  assert.match(claude, /FLUX SESSION START/);
  assert.ok(cli.startsWith(claude));
  assert.equal(agy.injectSteps[0]!.systemMessage.systemMessage, cli);
});

test('Claude notes are copied, removed ones disappear, notes by Gemini stay', () => {
  const base = mkdtempSync(join(tmpdir(), 'flux-sync-'));
  try {
    const root = join(base, 'my_repo');
    const notes = join(base, '.claude/projects', root.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
    const mine = join(root, 'AUDIT/SHARED/notes-from-gemini');
    mkdirSync(notes, { recursive: true });
    mkdirSync(mine, { recursive: true });
    writeFileSync(join(mine, 'g.md'), 'g');
    writeFileSync(join(notes, 'a.md'), 'a');
    writeFileSync(join(notes, 'b.md'), 'b');
    syncLocal(root, base);
    rmSync(join(notes, 'a.md'));
    syncLocal(root, base);
    assert.deepEqual(readdirSync(join(root, 'AUDIT/SHARED/memory')), ['b.md']);
    rmSync(notes, { recursive: true });
    syncLocal(root, base);
    assert.deepEqual(readdirSync(join(root, 'AUDIT/SHARED/memory')), ['b.md'], 'no notes found: the last copy stays');
    assert.equal(read(join(mine, 'g.md')), 'g');
  } finally {
    rmSync(base, { recursive: true });
  }
});
