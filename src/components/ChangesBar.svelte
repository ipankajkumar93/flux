<script lang="ts">
  import { tr } from '../lib/i18n';
  import { dialogFocus } from '../lib/a11y';
  import { closing } from '../lib/uiMotion';
  import { onMount, onDestroy, untrack } from 'svelte';
  import { stagedCount, externalUciConfigs, wizardSaving } from '../lib/stores';
  import { findExternalUciChanges } from '../lib/ubus';
  import { fetchPendingDiffs, applyPendingChanges, discardPendingChanges, type DiffLine } from '../lib/uciTx';
  import { toast } from '../lib/toast';
  import Loading from './Loading.svelte';

  let reviewOpen = $state(false);
  let diffs = $state<DiffLine[]>([]);
  let loading = $state(false);
  let busy = $state(false);
  let showRaw = $state(false);

  // Avoid flashing the bar mid-transaction during immediate Apply clicks (100-400ms);
  // only show it if staged UCI changes actually remain uncommitted on the router.
  let barVisible = $state(false);
  let showTimer: ReturnType<typeof setTimeout> | undefined;

  function onStagedCount(count: number) {
    if (count <= 0) {
      if (showTimer) { clearTimeout(showTimer); showTimer = undefined; }
      barVisible = false;
      return;
    }
    if (!barVisible && !showTimer) {
      showTimer = setTimeout(() => {
        showTimer = undefined;
        if ($stagedCount > 0) barVisible = true;
      }, 1000);
    }
  }

  function onKey(e: KeyboardEvent) {
    if (reviewOpen && e.key === 'Escape' && !busy) {
      e.preventDefault();
      reviewOpen = false;
    }
  }

  onMount(() => {
    window.addEventListener('keydown', onKey);
    void findExternalUciChanges().catch(() => { /* indicator only; applies check again and fail closed */ });
    return () => window.removeEventListener('keydown', onKey);
  });

  onDestroy(() => {
    if (showTimer) clearTimeout(showTimer);
  });

  async function openReview() {
    reviewOpen = true;
    loading = true;
    try {
      diffs = await fetchPendingDiffs();
    } catch {
      diffs = [];
      toast(tr('changesBar.couldNotReadPendingChanges', 'Could not read pending changes'), 'error');
    } finally {
      loading = false;
    }
  }

  async function applyAll() {
    busy = true;
    try {
      const cur = diffs.length ? diffs : await fetchPendingDiffs();
      const res = await applyPendingChanges(cur);
      reviewOpen = false;
      toast(res.rollback ? 'Applied — confirm to keep changes' : 'All staged changes applied', 'success');
    } catch {
      toast(tr('changesBar.couldNotApplyStagedChanges', 'Could not apply staged changes'), 'error');
    } finally {
      busy = false;
    }
  }

  async function discardAll() {
    busy = true;
    try {
      await discardPendingChanges();
      reviewOpen = false;
      diffs = [];
      toast(tr('changesBar.unsavedChangesDiscarded', 'Unsaved changes discarded'), 'info');
    } catch {
      toast(tr('changesBar.couldNotDiscardChanges', 'Could not discard changes'), 'error');
    } finally {
      busy = false;
    }
  }
  $effect.pre(() => {
    const count = $stagedCount;
    untrack(() => onStagedCount(count));
  });
</script>

{#if $wizardSaving}
  <!-- Apply or Discard here would cut into the wizard's own transaction. -->
{:else if barVisible && $stagedCount > 0}
  <div class="unsaved-bar" role="region" aria-label={tr('changesBar.unsavedRouterChanges', 'Unsaved router changes')}>
    <span><b>{tr('changesBar.unsavedChanges', 'Unsaved changes ({v})', { v: $stagedCount })}</b></span>
    <button class="btn sm" type="button" onclick={openReview} disabled={busy}>{tr('changesBar.review', 'Review')}</button>
    <button class="btn sm" type="button" onclick={discardAll} disabled={busy}>{tr('common.discard', 'Discard')}</button>
    <button class="btn sm primary" type="button" onclick={applyAll} disabled={busy}>{tr('common.apply', 'Apply')}</button>
  </div>
{:else if $externalUciConfigs.length > 0}
  <div class="unsaved-bar" role="region" aria-label={tr('changesBar.uncommittedExternalUciChanges', 'Uncommitted external UCI changes')}>
    <span><b>{tr('changesBar.externalChanges', 'External changes ({v})', { v: $externalUciConfigs.join(', ') })}</b></span>
    <button class="btn sm" type="button" onclick={openReview} disabled={busy}>{tr('changesBar.review', 'Review')}</button>
    <button class="btn sm" type="button" onclick={discardAll} disabled={busy}>{tr('common.discard', 'Discard')}</button>
  </div>
{/if}

{#if reviewOpen}
  <div class="overlay" role="presentation" use:closing onclick={(e) => { if (e.target === e.currentTarget && !busy) reviewOpen = false; }}>
    <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="chg-title" use:dialogFocus>
      <div class="chg-head">
        <span class="hcard-ic" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><use href="#i-edit" /></svg></span>
        <div>
          <h3 id="chg-title">{tr('changesBar.reviewPendingChanges', 'Review pending changes')}</h3>
          {#if diffs.length}<span class="muted u-fs-12-5">{tr('changesBar.stagedChange', '{count} staged change{v}', { count: diffs.length, v: diffs.length === 1 ? '' : 's' })}</span>{/if}
        </div>
      </div>
      {#if loading}
        <Loading at="pending-changes" inline label={tr('changesBar.readingStagedChangesFromThe', 'Reading staged changes from the router…')} />
      {:else if !diffs.length}
        <p class="hint">{tr('changesBar.noPendingUciChangesRemain', 'No pending UCI changes remain on this session.')}</p>
      {:else}
        <ul class="diff-list">
          {#each diffs as d, ki (ki)}
            <li class="diff-card">
              <div class="diff-top">
                <span class="chip">{d.op}</span>
                <span class="diff-sum">{d.summary}</span>
              </div>
              {#if showRaw}
                <code class="diff-raw">{d.op} {d.config}.{d.section}{d.option ? '.' + d.option : ''}{d.value ? ' = ' + d.value : ''}</code>
              {/if}
            </li>
          {/each}
        </ul>
        <label class="raw-chk"><input type="checkbox" bind:checked={showRaw} /> {tr('changesBar.showTechnicalUciKeys', 'Show technical UCI keys')}</label>
      {/if}
      <div class="row">
        <button class="btn" type="button" onclick={() => (reviewOpen = false)} disabled={busy}>{tr('common.close', 'Close')}</button>
        {#if diffs.length}
          <button class="btn" type="button" onclick={discardAll} disabled={busy}>{tr('changesBar.discardAll', 'Discard all')}</button>
          <button class="btn primary" type="button" onclick={applyAll} disabled={busy}>{busy ? tr('common.applying', 'Applying…') : tr('changesBar.applyChanges', 'Apply changes')}</button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .dlg { width: min(540px, 94vw); max-height: 92vh; overflow-y: auto; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 22px; box-shadow: 0 30px 80px -20px rgba(0,0,0,.45); }
  .chg-head { display: flex; align-items: center; gap: 11px; margin-bottom: 14px; }
  .chg-head .hcard-ic { width: 32px; height: 32px; border-radius: 9px; flex-shrink: 0; }
  .dlg h3 { margin: 0; font-size: 17.5px; }
  .diff-list { list-style: none; margin: 0 0 14px; padding: 0; max-height: 45vh; overflow-y: auto; display: grid; gap: 8px; font-size: 13.5px; }
  .diff-card { padding: 9px 11px; border-radius: 10px; border: 1px solid var(--line-soft); background: var(--panel-2); }
  .diff-top { display: flex; align-items: flex-start; gap: 8px; }
  .diff-raw { display: block; color: var(--muted); font-size: 12px; margin-top: 4px; word-break: break-all; }
  .raw-chk { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); margin-bottom: 14px; cursor: pointer; }
  .row { display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap; }
  @media (max-width: 520px) {
    .dlg { padding: 18px; }
    .row { display: grid; grid-template-columns: 1fr 1fr; }
    .row > .btn.primary { grid-column: 1 / -1; }
  }
</style>
