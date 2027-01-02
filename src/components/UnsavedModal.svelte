<script lang="ts">
  import { tr } from '../lib/i18n';
  import { dialogFocus } from '../lib/a11y';
  import { onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import { closing, portal } from '../lib/uiMotion';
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

  let labelText = $derived($unsavedPrompt.labels.length
    ? `You have unsaved changes in ${$unsavedPrompt.labels.join(', ')}. Save them before leaving, or discard your edits?`
    : 'You have unsaved changes. Save them before leaving, or discard your edits?');
</script>

{#if $unsavedPrompt.open}
  <div
    class="overlay"
    role="presentation"
    use:portal
    use:closing
    onclick={(e) => { if (e.target === e.currentTarget && !$unsavedPrompt.busy) cancelUnsavedPrompt(); }}
  >
    <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="unsaved-title" use:dialogFocus>
      <div class="un-head">
        <span class="hcard-ic tone-warn" aria-hidden="true"><Icon name="i-warn" size={18} /></span>
        <h3 id="unsaved-title">{tr('unsavedModal.unsavedChanges', 'Unsaved changes')}</h3>
      </div>
      <p>{labelText}</p>
      <div class="row">
        <button class="btn" type="button" onclick={cancelUnsavedPrompt} disabled={$unsavedPrompt.busy}>{tr('common.cancel', 'Cancel')}</button>
        <button class="btn danger" type="button" onclick={discardAndProceed} disabled={$unsavedPrompt.busy}>{tr('common.discard', 'Discard')}</button>
        <button class="btn primary" type="button" onclick={() => { void saveAndProceed(); }} disabled={$unsavedPrompt.busy}>
          {$unsavedPrompt.busy ? tr('common.saving', 'Saving…') : tr('common.save', 'Save')}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .dlg {
    width: min(460px, 94vw);
    max-height: 92vh;
    overflow-y: auto;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: 22px;
    box-shadow: 0 30px 80px -20px rgba(0,0,0,.45);
  }
  .un-head { display: flex; align-items: center; gap: 11px; margin-bottom: 10px; }
  .un-head .hcard-ic { width: 32px; height: 32px; border-radius: 9px; flex-shrink: 0; }
  .dlg h3 { margin: 0; font-size: 17.5px; }
  .dlg p { margin: 0 0 18px; color: var(--ink-dim); font-size: 14px; line-height: 1.55; }
  .row { display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap; }
  @media (max-width: 520px) {
    .dlg { padding: 18px; }
    .row { display: grid; grid-template-columns: 1fr 1fr; }
    .row > .btn.primary { grid-column: 1 / -1; }
  }
</style>
