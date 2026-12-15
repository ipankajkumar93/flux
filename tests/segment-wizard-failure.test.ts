import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Regression (Phase 3, C-43 High + C-45, 2026-12-15): a failed wizard apply left its partial batch staged
// (the next apply from any screen would commit it), and after an automatic rollback the list kept
// showing the reverted segment. (No component-test setup exists yet: source guard.)
test('segment wizard discards a failed batch and refreshes after a rollback', () => {
  const src = readFileSync(join(process.cwd(), 'src/components/SegmentWizard.svelte'), 'utf8');
  const apply = src.slice(src.indexOf('async function handleApply'), src.indexOf('async function handleCancel'));
  const catchBlock = apply.slice(apply.indexOf('} catch'));
  assert.match(catchBlock, /discardSegmentStagedChanges\(\)/, 'failed batch is discarded');
  assert.match(apply, /onRevert: \(\) => \{[\s\S]{0,240}?onSaved\(\)/, 'list refreshed after an automatic rollback');
});
