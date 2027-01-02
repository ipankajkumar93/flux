<script lang="ts">
  import { tr } from '../lib/i18n';
  import { dialogFocus } from '../lib/a11y';
  import { closing } from '../lib/uiMotion';
  import Icon from './Icon.svelte';
  import { confirmState, keepChanges, revertChanges } from '../lib/confirm';
  import { t } from '../lib/i18n';

  let pct = $derived($confirmState.totalSeconds > 0
    ? Math.max(0, Math.min(100, ($confirmState.seconds / $confirmState.totalSeconds) * 100))
    : 0);

  // Move keyboard focus into the dialog when it opens (the page behind it is inert).
  function focusOnOpen(node: HTMLElement) {
    node.focus();
  }
</script>

{#if $confirmState.active}
  <div class="overlay" use:closing>
    <div class="dlg" role="dialog" aria-modal="true" aria-labelledby="ca-title" tabindex="-1" use:focusOnOpen use:dialogFocus>
      <div class="ca-head">
        <div class="ca-head-l">
          <span class="hcard-ic tone-warn" aria-hidden="true"><Icon name="i-clock" size={18} /></span>
          <h3 id="ca-title">{t('confirm.title')}</h3>
        </div>
        <span class="statechip st-sched">{tr('confirmApply.pendingConfirm', 'Pending confirm')}</span>
      </div>
      <p>
        {#if $confirmState.newUrl}
          {tr('confirmApply.appliedAndFluxContinuesAt', '{label} applied and Flux continues at', { label: $confirmState.label })} <b class="mono">{$confirmState.newOrigin}</b>{tr('confirmApply.openFluxThereAndConfirm', '. Open Flux there and confirm before the countdown ends, or it automatically restores previous settings.')}
        {:else}
          {tr('confirmApply.appliedIfYouCanStill', '{label} applied. If you can still reach the router, press', { label: $confirmState.label })} <b>{t('confirm.keep')}</b>{tr('confirmApply.ifSomethingBrokeWaitOr', '. If something broke, wait or press Revert — the router automatically restores previous settings.')}
        {/if}
      </p>
      {#if $confirmState.warnings.length}
        <ul class="ca-warn" aria-label={tr('confirmApply.connectionWarnings', 'Connection warnings')}>
          {#each $confirmState.warnings as w, ki (ki)}
            <li>{w}</li>
          {/each}
        </ul>
      {/if}
      <div class="cd-row">
        <span class="cd">{t('confirm.revertingIn', { seconds: $confirmState.seconds })}</span>
        <span class="probe" class:bad={!$confirmState.reachable}>
          {$confirmState.newUrl ? tr('confirmApply.originChanged', 'Origin changed') : $confirmState.checking ? $confirmState.checking : $confirmState.probing ? t('confirm.probing') : $confirmState.reachable ? t('confirm.reachable') : t('confirm.waiting')}
        </span>
      </div>
      <div class="cd-bar"><i style="width:{pct}%"></i></div>
      <div class="row">
        <button class="btn" onclick={revertChanges} disabled={$confirmState.probing}>{t('confirm.revertNow')}</button>
        {#if $confirmState.newUrl}
          <a class="btn primary u-text-decoration-none" href={$confirmState.newUrl}>{tr('confirmApply.open', 'Open {newOrigin}', { newOrigin: $confirmState.newOrigin })}</a>
        {:else}
          <button class="btn primary" onclick={keepChanges} disabled={$confirmState.probing}>
            {$confirmState.probing ? t('confirm.probing') : t('confirm.keep')}
          </button>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .dlg { width: min(460px, 94vw); max-height: 92vh; overflow-y: auto; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 22px; box-shadow: 0 30px 80px -20px rgba(0,0,0,.45); }
  .ca-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
  .ca-head-l { display: flex; align-items: center; gap: 10px; }
  .ca-head-l .hcard-ic { width: 32px; height: 32px; border-radius: 9px; flex-shrink: 0; }
  .ca-head h3 { margin: 0; font-size: 17.5px; }
  .dlg p { margin: 0 0 14px; color: var(--ink-dim); font-size: 14px; line-height: 1.55; }
  .ca-warn { margin: 0 0 14px; padding: 10px 12px 10px 26px; border-radius: 10px; background: rgba(247,144,9,.1); border: 1px solid rgba(247,144,9,.32); color: var(--ink); font-size: 13.5px; display: grid; gap: 4px; }
  .cd-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
  .cd { font-size: 14px; color: var(--warn-text); font-weight: 600; font-variant-numeric: tabular-nums; }
  .probe { font-size: 12.5px; color: var(--good-text); font-weight: 600; }
  .probe.bad { color: var(--crit-text); }
  .cd-bar { height: 5px; border-radius: 4px; background: var(--line-soft); overflow: hidden; margin-bottom: 18px; }
  .cd-bar i { display: block; height: 100%; background: var(--warn); transition: width .9s linear; }
  .row { display: flex; gap: 10px; justify-content: flex-end; flex-wrap: wrap; }
  @media (max-width: 520px) {
    .dlg { padding: 18px; }
    .row { display: grid; grid-template-columns: 1fr 1fr; }
  }
</style>
