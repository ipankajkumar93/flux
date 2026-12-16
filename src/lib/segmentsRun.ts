// Network Segments page actions (U-R5l): return unused ports, repair, delete and disable VLAN mode. Each one
// refuses to run over someone else's staged edits (C-44), builds its operations from a fresh read of the
// router (C-48; disable works on the page snapshot it shows), stages them and applies with the 60 s
// rollback. A failure after staging reverts the staged segment configs. Router calls are injectable.
import { t } from './i18n';
import {
  applyWithRollback,
  discardSegmentStagedChanges,
  ensureNoOtherStagedChanges,
  loadSegmentsSnapshot,
  stageUciOps
} from './segments';
import { buildSegmentDeleteOps, buildSegmentWriteOps, type Segment } from './segmentsModel';
import { toast } from './toast';
import {
  buildDisableVlanModeOps,
  buildOrphanPortsReturnOps,
  buildReturnPortsOps,
  buildSegmentVlanAndPortOps,
  type SwitchInventory
} from './vlanAdapters';

export const segmentsDeps = {
  ensureNoOtherStagedChanges,
  loadSegmentsSnapshot,
  stageUciOps,
  applyWithRollback,
  discardSegmentStagedChanges,
  toast
};
export type SegmentsDeps = typeof segmentsDeps;

/** Rollback window for every change made on this page. */
export const SEGMENT_ROLLBACK_SEC = 60;

const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message) || fallback;

/** Put ports that belong to no network back on the main LAN. */
export async function returnOrphanPorts(onChanged: () => void, deps: SegmentsDeps = segmentsDeps): Promise<boolean> {
  let staged = false;
  try {
    await deps.ensureNoOtherStagedChanges();
    // Re-read so the port lists are current, not the page-open snapshot (C-48).
    const fresh = await deps.loadSegmentsSnapshot();
    const ops = buildOrphanPortsReturnOps(fresh.inventory, fresh.mgmtVlanId ?? null);
    if (!ops.length) {
      deps.toast.error('Could not find the main LAN VLAN to return these ports to.');
      return false;
    }
    staged = true;
    await deps.stageUciOps(ops);
    await deps.applyWithRollback('Return unused ports to Main LAN', SEGMENT_ROLLBACK_SEC, {
      onKeep: () => onChanged(),
      onRevert: () => {
        deps.toast.warn('Port change reverted automatically.');
        onChanged();
      }
    });
    return true;
  } catch (e) {
    if (staged) await deps.discardSegmentStagedChanges();
    deps.toast.error(errText(e, 'Could not return the ports to the main LAN.'));
    return false;
  }
}

/** Rewrite a broken segment exactly as it is (fixes invalid zone names / missing bridge). */
export async function repairSegment(
  seg: Segment,
  onChanged: () => void,
  deps: SegmentsDeps = segmentsDeps
): Promise<boolean> {
  let staged = false;
  try {
    await deps.ensureNoOtherStagedChanges();
    // Re-read so the rewrite starts from the router's current state (C-48).
    const fresh = await deps.loadSegmentsSnapshot();
    const cur = fresh.segments.find((x) => x.slug === seg.slug);
    if (!cur) throw new Error(t('segments.gone', { name: seg.name }, '{name} no longer exists on the router.'));
    const vlanOps = buildSegmentVlanAndPortOps(
      cur.slug,
      cur.vlanId,
      cur.ports,
      fresh.inventory,
      fresh.mgmtVlanId ?? null
    );
    staged = true;
    await deps.stageUciOps(buildSegmentWriteOps(cur, fresh.uci, vlanOps, fresh.inventory.vlanNetdev));
    await deps.applyWithRollback(`Repair ${seg.name}`, SEGMENT_ROLLBACK_SEC, {
      onKeep: () => onChanged(),
      onRevert: () => {
        deps.toast.warn('Repair reverted automatically.');
        onChanged();
      }
    });
    return true;
  } catch (e) {
    if (staged) await deps.discardSegmentStagedChanges();
    deps.toast.error(errText(e, 'Could not repair this network.'));
    return false;
  }
}

/** Delete the segment AND give its untagged ports back to the main LAN (else they end up in no VLAN). */
export async function deleteSegment(
  deleteTarget: Segment,
  onChanged: () => void,
  deps: SegmentsDeps = segmentsDeps
): Promise<boolean> {
  let staged = false;
  try {
    await deps.ensureNoOtherStagedChanges();
    // Re-read so the port lists are current, not the page-open snapshot (C-48).
    const fresh = await deps.loadSegmentsSnapshot();
    const ops = [
      ...buildReturnPortsOps(deleteTarget.slug, fresh.inventory, fresh.mgmtVlanId),
      ...buildSegmentDeleteOps(deleteTarget.slug, fresh.uci)
    ];
    staged = true;
    await deps.stageUciOps(ops);
    await deps.applyWithRollback(`Remove ${deleteTarget.name} network`, SEGMENT_ROLLBACK_SEC, {
      onKeep: () => onChanged(),
      onRevert: () => {
        deps.toast.warn('Segment removal reverted automatically.');
        onChanged();
      }
    });
    deps.toast.info(`Removing ${deleteTarget.name} — confirming connectivity…`);
    return true;
  } catch (e) {
    if (staged) await deps.discardSegmentStagedChanges();
    deps.toast.error(errText(e, 'Failed to delete network segment.'));
    return false;
  }
}

/** Switch the main LAN back to the flat bridge. 'nothing' when there is nothing to undo. */
export async function disableVlanMode(
  inventory: SwitchInventory,
  onChanged: () => void,
  deps: SegmentsDeps = segmentsDeps
): Promise<'nothing' | 'done' | 'failed'> {
  const ops = buildDisableVlanModeOps(inventory);
  if (!ops.length) return 'nothing';
  let staged = false;
  try {
    await deps.ensureNoOtherStagedChanges();
    staged = true;
    await deps.stageUciOps(ops);
    await deps.applyWithRollback('Disable VLAN mode', SEGMENT_ROLLBACK_SEC, {
      onKeep: () => onChanged(),
      onRevert: () => {
        deps.toast.warn('VLAN mode disable reverted automatically.');
        onChanged();
      }
    });
    deps.toast.info('Reverting to flat bridge — confirming connectivity…');
    return 'done';
  } catch (e) {
    if (staged) await deps.discardSegmentStagedChanges();
    deps.toast.error(errText(e, 'Failed to disable VLAN mode.'));
    return 'failed';
  }
}
