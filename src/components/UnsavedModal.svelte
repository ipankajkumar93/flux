<script lang="ts">
  import { onDestroy } from 'svelte';
  import { portal } from '../lib/uiMotion';
  import {
    unsavedPrompt,
    cancelUnsavedPrompt,
    discardAndProceed,
    saveAndProceed
  } from '../lib/unsaved';

  function onKey(e: KeyboardEvent) {
    if ($unsavedPrompt.open && e.key === 'Escape' && !$unsavedPrompt.busy) {
      e.preventDefault();
      cancelUnsavedPrompt();
    }
  }
  if (typeof window !== 'undefined') window.addEventListener('keydown', onKey);
  onDestroy(() => {
    if (typeof window !== 'undefined') window.removeEventListener('keydown', onKey);
  });

  $: labelText = $unsavedPrompt.labels.length
    ? `You have unsaved changes in ${$unsavedPrompt.labels.join(', ')}. Save them before leaving, or discard your edits?`
    : 'You have unsaved changes. Save them before leaving, or discard your edits?';
</script>

{#if $unsavedPrompt.open}
  <div
    class="overlay"
    role="presentation"
    use:portal
    on:click={(e) => { if (e.target === e.currentTarget && !$unsavedPrompt.busy) cancelUnsavedPrompt(); }}
  >
    <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="unsaved-title">
      <h3 id="unsaved-title">Unsaved changes</h3>
      <p>{labelText}</p>
      <div class="row">
        <button class="btn" type="button" on:click={cancelUnsavedPrompt} disabled={$unsavedPrompt.busy}>Cancel</button>
        <button class="btn danger" type="button" on:click={discardAndProceed} disabled={$unsavedPrompt.busy}>Discard</button>
        <button class="btn primary" type="button" on:click={() => { void saveAndProceed(); }} disabled={$unsavedPrompt.busy}>
          {$unsavedPrompt.busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .dlg {
    width: min(460px, 92vw);
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 16px;
    padding: 24px;
    box-shadow: 0 30px 80px -20px rgba(0,0,0,.45);
  }
  .dlg h3 { margin: 0 0 8px; font-size: 18px; }
  .dlg p { margin: 0 0 18px; color: var(--ink-dim); font-size: 14.5px; line-height: 1.55; }
  .row { display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap; }
</style>
