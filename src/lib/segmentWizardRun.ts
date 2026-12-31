// Segment wizard stage / apply flow (lockout-capable: network, dhcp, wireless, firewall under a 60 s
// router rollback). Dependencies are injectable so tests can record every step.
import {
  applyWithRollback,
  discardSegmentStagedChanges,
  ensureNoOtherStagedChanges,
  loadSegmentsSnapshot,
  previewStagedChanges,
  stageUciOps,
  type SegmentsSnapshot
} from './segments';
import type { RadioInfo, Segment } from './segmentsModel';
import type { DiffLine } from './uciTx';
import { toast } from './toast';
import { dumpWithUplink } from './uplinkRange';
import { buildWizardOps, validateWizard } from './segmentWizard';

/** Router rollback window for a segment apply (the confirm dialog counts down from it). */
export const SEGMENT_ROLLBACK_SEC = 60;

export const wizardDeps = {
  applyWithRollback,
  discardSegmentStagedChanges,
  dumpWithUplink,
  ensureNoOtherStagedChanges,
  loadSegmentsSnapshot,
  previewStagedChanges,
  stageUciOps,
  toast
};

/** Stage the segment's ops and return the UCI diff (Technical Details). Never replaces anyone else's staged edits. */
export async function stagePreview(form: Segment, snapshot: SegmentsSnapshot, deps = wizardDeps): Promise<DiffLine[]> {
  await deps.ensureNoOtherStagedChanges();
  await deps.stageUciOps(buildWizardOps(form, snapshot));
  return (await deps.previewStagedChanges()).lines;
}

export interface ApplyArgs {
  form: Segment;
  editing: Segment | null;
  /** Our own Technical Details stage is in place (it is replaced, not kept). */
  stagedPreview: boolean;
  /** Radios as validated when the wizard opened (edited segment's own SSIDs not counted). */
  radios: RadioInfo[];
  /** Applied: the window can close. */
  onSaved: () => void;
  /** Kept or undone some seconds later: read the list again. The window may show another segment by then. */
  onSettled: () => void;
}

/**
 * Validate against a fresh read, stage, and apply with rollback. On any failure the partial batch is
 * discarded so the next apply from any screen cannot commit it (C-43). Returns true when applied.
 */
export async function applySegmentWizard(a: ApplyArgs, deps = wizardDeps): Promise<boolean> {
  const { form, editing, onSaved, onSettled } = a;
  let staged = false;
  try {
    // Our own technical-preview stage is replaced; anything else staged is never dropped (C-44).
    if (a.stagedPreview) staged = true;
    else await deps.ensureNoOtherStagedChanges();
    if (a.stagedPreview) await deps.discardSegmentStagedChanges();
    // Build from the router's current state, not the snapshot from when the wizard opened (C-48).
    await deps.dumpWithUplink(); // its range has to be known for the check below (HW-131)
    const fresh = await deps.loadSegmentsSnapshot(editing?.slug);
    const freshErrors = validateWizard(form, fresh, a.radios, Boolean(editing)).errors;
    if (freshErrors.length) throw new Error(freshErrors[0]);
    staged = true;
    await deps.stageUciOps(buildWizardOps(form, fresh));
    const verb = editing ? 'Update' : 'Create';
    await deps.applyWithRollback(`${verb} ${form.name} segment`, SEGMENT_ROLLBACK_SEC, {
      onKeep: () => onSettled(),
      onRevert: () => {
        deps.toast.warn(`${form.name} changes reverted automatically to protect connectivity.`);
        onSettled(); // re-read: the list must not keep showing the reverted segment (C-45)
      }
    });
    deps.toast.info(`${form.name} applied — confirming router connectivity…`);
    onSaved();
    return true;
  } catch (e: unknown) {
    // Never leave a partial batch staged: the next apply from any screen would commit it (C-43).
    if (staged) await deps.discardSegmentStagedChanges().catch(() => {});
    deps.toast.error((e instanceof Error && e.message) || 'Failed to apply network segment.');
    return false;
  }
}
