<script lang="ts">
  import { tr } from '../../lib/i18n';
  // LAN → Apply: review the changes and any lockout warnings before the 120 s rollback apply.
  import Modal from '../Modal.svelte';
  import type { LanDiff } from '../../lib/lanView';

  interface Props {
    open: boolean;
    warnings: string[];
    diffs: LanDiff[];
    busy: boolean;
    onConfirm: () => Promise<void>;
    onCancel: () => void;
  }

  let { open, warnings, diffs, busy, onConfirm, onCancel }: Props = $props();
</script>

<Modal
  {open}
  title={warnings.length ? tr('lanApplyConfirm.confirmLanConnectionChange', 'Confirm LAN connection change') : tr('lanApplyConfirm.reviewLanChanges', 'Review LAN changes')}
  confirmLabel={tr('lanApplyConfirm.applyWithRollbackTimer', 'Apply with rollback timer')}
  danger={warnings.length > 0}
  {busy}
  {onConfirm}
  {onCancel}
>
  {#if diffs.length}
    <div class="ro-box" style="width:100%;margin-bottom:10px">
      {#each diffs as d (d.label)}
        <div class="ro-row">
          <span class="ro-tag">{d.label}</span>
          <span class="ro-val mono">{d.before} → {d.after}</span>
        </div>
      {/each}
    </div>
  {/if}
  {#if warnings.length}
    <ul style="margin:0 0 8px;padding-left:18px;display:grid;gap:6px;font-size:13px;line-height:1.45">
      {#each warnings as w, i (i)}<li>{w}</li>{/each}
    </ul>
  {/if}
  <p class="hint" style="margin:0">
    {tr('lanApplyConfirm.autoRollbackWillRestoreYour', 'Auto-rollback will restore your previous settings if you cannot confirm within 120 seconds.')}
  </p>
</Modal>
