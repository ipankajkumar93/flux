<script lang="ts">
  import { untrack } from 'svelte';
  import { tr } from '../lib/i18n';
  // Renders requests from lib/ask.ts (plugin confirmations) with the shared Modal.
  import Modal from './Modal.svelte';
  import { askState, settleAsk } from '../lib/ask';

  let checked = $state(false);
  let shown: unknown = null;
  // Each new request starts unticked.
  function resetFor(s: unknown) {
    if (s !== shown) { shown = s; checked = false; }
  }
  $effect.pre(() => {
    const ask = $askState;
    untrack(() => resetFor(ask));
  });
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
      <p class="hint u-m-0-0-12">{p}</p>
    {/each}
    {#if $askState.checkbox}
      <label class="followlbl u-flex u-items-flex-start u-gap-8 u-fs-13-5">
        <input type="checkbox" bind:checked class="u-mt-3" />
        <span>{$askState.checkbox}</span>
      </label>
      {#if $askState.checkboxHint}<p class="hint u-m-6-0-0">{$askState.checkboxHint}</p>{/if}
    {/if}
  {/if}
</Modal>
