<script lang="ts">
  import { tr } from '../../lib/i18n';
  // The wizard's frame: title, step tabs, scrolling body and the Back / Next / Apply buttons.
  import type { Snippet } from 'svelte';
  import { dialogFocus } from '../../lib/a11y';
  import { STEPS } from '../../lib/segmentWizard';
  import { closing, portal } from '../../lib/uiMotion';
  import Icon from '../Icon.svelte';
  import './steps.css';

  interface Props {
    step: number;
    /** Name of the segment being edited ('' for a new one). */
    editing: string;
    /** What must be fixed before Next works. */
    stepErrors: string[];
    canApply: boolean;
    busy: boolean;
    onCancel: () => void;
    onApply: () => void;
    children: Snippet;
  }
  let { step = $bindable(), editing, stepErrors, canApply, busy, onCancel, onApply, children }: Props = $props();

  function scrollToErrors(e: MouseEvent) {
    (e.currentTarget as HTMLElement)
      .closest('[role=dialog]')
      ?.querySelector('.sw-errors')
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
</script>

<!-- Tapping outside does NOT close: on phones that discarded everything typed so far. -->
<div class="sw-backdrop" role="presentation" use:portal use:closing>
  <div
    class="sw-dialog"
    role="dialog"
    aria-modal="true"
    aria-label={editing ? `Edit ${editing}` : tr('segmentWizard.newNetworkSegment', 'New Network Segment')}
    tabindex="-1"
    use:dialogFocus
    onclick={(e) => e.stopPropagation()}
    onkeydown={(e) => {
      if (e.key === 'Escape') onCancel();
    }}
  >
    <div class="sw-head">
      <div class="sw-head-l">
        <div class="hcard-ic tone-violet" aria-hidden="true"><Icon name="i-segments" size={19} /></div>
        <div>
          <h2>{editing ? `Edit ${editing}` : tr('segmentWizard.createNetworkSegment', 'Create Network Segment')}</h2>
          <div class="muted">
            {tr('segmentWizard.stepOf', 'Step {v} of {count} — {v2}', {
              v: step + 1,
              count: STEPS.length,
              v2: STEPS[step]
            })}
          </div>
        </div>
      </div>
      <button type="button" class="btn icon-only ghost" aria-label={tr('common.close', 'Close')} onclick={onCancel}>
        <Icon name="i-x" size={16} />
      </button>
    </div>

    <div class="sw-steps" role="tablist" aria-label={tr('segmentWizard.wizardSteps', 'Wizard steps')}>
      {#each STEPS as s, idx (s)}
        <button
          type="button"
          class="sw-step"
          class:active={step === idx}
          class:done={idx < step}
          disabled={idx > step && stepErrors.length > 0}
          onclick={() => (step = idx)}
        >
          <span class="sw-num">{idx + 1}</span>
          <span>{s}</span>
        </button>
      {/each}
    </div>

    <div class="sw-body">
      {@render children()}
    </div>

    <div class="sw-foot">
      <button type="button" class="btn" disabled={busy} onclick={onCancel}>{tr('common.cancel', 'Cancel')}</button>
      <div class="sw-foot-right">
        {#if step > 0}
          <button type="button" class="btn" disabled={busy} onclick={() => step--}>
            {tr('segmentWizard.back', 'Back')}
          </button>
        {/if}
        {#if step < STEPS.length - 1}
          {#if stepErrors.length}
            <!-- The list sits at the end of the scrolling body; say why Next is disabled right here. -->
            <button type="button" class="btn ghost sw-why" title={stepErrors[0]} onclick={scrollToErrors}>
              {stepErrors.length === 1
                ? tr('segmentWizard.1ThingToFix', '1 thing to fix')
                : `${stepErrors.length} things to fix`} ↓
            </button>
          {/if}
          <button
            type="button"
            class="btn primary"
            disabled={stepErrors.length > 0}
            title={stepErrors[0] || ''}
            onclick={() => step++}
          >
            {tr('segmentWizard.next', 'Next')}
          </button>
        {:else}
          <button type="button" class="btn primary" disabled={busy || !canApply} onclick={onApply}>
            {busy
              ? tr('common.applying', 'Applying…')
              : editing
                ? tr('segmentWizard.saveApply', 'Save & apply')
                : tr('segmentWizard.createApply', 'Create & apply')}
          </button>
        {/if}
      </div>
    </div>
  </div>
</div>

<style>
  .sw-backdrop {
    position: fixed;
    inset: 0;
    z-index: 120;
    background: rgba(10, 14, 24, 0.56);
    -webkit-backdrop-filter: blur(3px);
    backdrop-filter: blur(3px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .sw-dialog {
    width: min(760px, 100%);
    max-height: 92vh;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  /* Only the body scrolls: a short screen must not squeeze the title, the steps or the buttons. */
  .sw-head,
  .sw-steps,
  .sw-foot {
    flex-shrink: 0;
  }
  .sw-head {
    padding: 16px 20px;
    border-bottom: 1px solid var(--line-soft);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .sw-head-l {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .sw-head h2 {
    margin: 0 0 2px;
    font-size: 17px;
  }
  .sw-steps {
    display: flex;
    gap: 6px;
    padding: 8px 16px;
    background: var(--panel-2);
    border-bottom: 1px solid var(--line-soft);
    overflow-x: auto;
    scrollbar-width: none;
  }
  .sw-steps::-webkit-scrollbar {
    display: none;
  }
  @media (pointer: coarse) {
    .sw-step {
      min-height: 44px;
    }
  }
  .sw-step {
    flex: 1 0 auto;
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    border-radius: 9px;
    padding: 7px 10px;
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    cursor: pointer;
    white-space: nowrap;
  }
  .sw-step.done {
    color: var(--ink);
  }
  .sw-step.done .sw-num {
    background: var(--good-soft);
    color: var(--good-text);
  }
  .sw-step.active {
    background: var(--panel);
    color: var(--ink);
    border-color: var(--accent);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06);
  }
  .sw-num {
    width: 19px;
    height: 19px;
    border-radius: 50%;
    background: var(--line);
    color: var(--ink);
    display: inline-grid;
    place-items: center;
    font-size: 11px;
    font-weight: 700;
  }
  .sw-step.active .sw-num {
    background: var(--accent);
    color: var(--on-accent);
  }
  .sw-body {
    padding: 16px 18px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    flex: 1;
    min-height: 0;
  }
  /* A flex column shrinks children to fit; collapsed <details class="adv"> (overflow:hidden) were
     squeezed to thin lines with their titles clipped. Children keep their natural height. */
  .sw-body > :global(*) {
    flex-shrink: 0;
  }
  .sw-foot {
    padding: 12px 18px;
    border-top: 1px solid var(--line-soft);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .sw-foot-right {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .sw-why {
    color: var(--warn-text);
    font-weight: 600;
  }
  @media (max-width: 560px) {
    .sw-backdrop {
      padding: 8px;
      align-items: flex-end;
    }
    .sw-dialog {
      max-height: 94vh;
      border-radius: 16px;
    }
    .sw-head,
    .sw-body,
    .sw-foot {
      padding-left: 14px;
      padding-right: 14px;
    }
    .sw-foot {
      flex-direction: column-reverse;
      align-items: stretch;
    }
    .sw-foot-right {
      display: grid;
      grid-template-columns: 1fr 1fr;
    }
    /* The hint above, then Back and Next side by side. */
    .sw-why {
      grid-column: 1 / -1;
      order: -1;
    }
    .sw-foot-right > :only-child {
      grid-column: 1 / -1;
    }
    .sw-foot > .btn {
      width: 100%;
    }
  }
</style>
