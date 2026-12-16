<script lang="ts">
  import { tr } from '../lib/i18n';
  // Renders requests from lib/ask.ts (plugin confirmations) with the shared Modal.
  import Modal from './Modal.svelte';
  import { askState, settleAsk } from '../lib/ask';

  let checked = false;
  let shown: unknown = null;
  // Each new request starts unticked.
  function resetFor(s: unknown) {
    if (s !== shown) { shown = s; checked = false; }
  }
  $: resetFor($askState);
</script>

<Modal
  open={Boolean($askState)}
  title={$askState?.title ?? ''}
  confirmLabel={$askState?.confirmLabel ?? tr('common.confirm', 'Confirm')}
  cancelLabel={$askState?.cancelLabel ?? tr('common.cancel', 'Cancel')}
  danger={Boolean($askState?.danger)}
  onConfirm={() => settleAsk(true, checked)}
  onCancel={() => settleAsk(false)}
>
  {#if $askState}
    {#each $askState.paragraphs ?? [] as p, ki (ki)}
      <p class="hint" style="margin:0 0 12px">{p}</p>
    {/each}
    {#if $askState.checkbox}
      <label class="followlbl" style="display:flex;align-items:flex-start;gap:8px;font-size:13.5px">
        <input type="checkbox" bind:checked style="margin-top:3px" />
        <span>{$askState.checkbox}</span>
      </label>
      {#if $askState.checkboxHint}<p class="hint" style="margin:6px 0 0">{$askState.checkboxHint}</p>{/if}
    {/if}
  {/if}
</Modal>
