import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Regression (Phase 3, C-43 High + C-45, 2026-12-15): a failed wizard apply left its partial batch staged
// (the next apply from any screen would commit it), and after an automatic rollback the list kept
// showing the reverted segment. Since U-R5d the flow is lib/segmentWizardRun.ts; its behaviour is tested
// with recorded steps in tests/segment-wizard-helpers.test.ts. This guard keeps the shape visible.
test('segment wizard discards a failed batch and refreshes after a rollback', () => {
  const src = readFileSync(join(process.cwd(), 'src/lib/segmentWizardRun.ts'), 'utf8');
  const apply = src.slice(src.indexOf('export async function applySegmentWizard'));
  const catchBlock = apply.slice(apply.indexOf('} catch'));
  assert.match(catchBlock, /discardSegmentStagedChanges\(\)/, 'failed batch is discarded');
  assert.match(apply, /onRevert: \(\) => \{[\s\S]{0,240}?onSettled\(\)/, 'list refreshed after an automatic rollback');
  const wizard = readFileSync(join(process.cwd(), 'src/components/SegmentWizard.svelte'), 'utf8');
  assert.match(
    wizard,
    /await applySegmentWizard\(\{ form, editing, stagedPreview, radios: editRadioList, onSaved, onSettled \}\)/,
    'the wizard uses it'
  );
  assert.match(wizard, /if \(open\) untrack\(start\)/, 'a new reading of the router never resets what was typed');
});
