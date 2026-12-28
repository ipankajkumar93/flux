<script lang="ts">
  import Facts from '../Facts.svelte';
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
    <Facts wide class="u-mb-10">
      {#each diffs as d (d.label)}
        <dt>{d.label}</dt>
        <dd><span class="was">{d.before}</span> → {d.after}</dd>
      {/each}
    </Facts>
  {/if}
  {#if warnings.length}
    <ul class="u-m-0-0-8 u-pl-18 u-grid u-gap-6 u-fs-13 u-lh-1-45">
      {#each warnings as w, i (i)}<li>{w}</li>{/each}
    </ul>
  {/if}
  <p class="hint u-m-0">
    {tr('lanApplyConfirm.autoRollbackWillRestoreYour', 'Auto-rollback will restore your previous settings if you cannot confirm within 120 seconds.')}
  </p>
</Modal>
