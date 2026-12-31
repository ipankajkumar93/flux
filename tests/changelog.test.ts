// CHANGELOG.md is kept by day, and both agents know that they write it (user rule 2026-12-30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file: string): string => readFileSync(file, 'utf8');

test('the changelog lists its days once, newest first, each with its kinds of change', () => {
  const log = read('CHANGELOG.md');
  const days = [...log.matchAll(/^### (\d{4}-\d{2}-\d{2})$/gm)].map((m) => m[1]!);
  assert.ok(days.length > 0, 'has days');
  assert.deepEqual(days, [...new Set(days)].sort().reverse());
  for (const part of log.split(/^### /m).slice(1)) {
    const kinds = [...part.matchAll(/^#### (.+)$/gm)].map((m) => m[1]!);
    if (!/^\d{4}-\d{2}-\d{2}\n/.test(part)) continue;
    assert.ok(kinds.length > 0, part.slice(0, 10));
    for (const kind of kinds) assert.match(kind, /^(Security|Added|Changed|Fixed|Removed)$/, part.slice(0, 10));
  }
});

test('the changelog is public: no internal numbers or notes', () => {
  const newest = read('CHANGELOG.md').split('### 2026-12-27 and earlier')[0]!;
  assert.doesNotMatch(newest, /\bHW-?\d+|\bU-[A-Z]{3,}|AUDIT\/|\.uc\b|\.svelte\b/);
});

test('the rule stands where both agents read it', () => {
  for (const file of ['CLAUDE.md', '.claude/skills/openwrt-ui-quality/references/definition-of-done.md', 'GEMINI.md']) {
    assert.match(read(file), /`CHANGELOG\.md`/, file);
    assert.match(read(file), /`TO_DO\.md`/, file);
  }
});
