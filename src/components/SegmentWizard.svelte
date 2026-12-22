<script lang="ts">
  import { tr } from '../lib/i18n';
  // Network segment wizard: Purpose → Connect (Wi-Fi, ports, network settings, access rules) → Review,
  // applied under a 60 s router rollback. Steps live in ./segmentWizard/, logic in lib/segmentWizard*.ts.
  import { dialogFocus } from '../lib/a11y';
  import Icon from './Icon.svelte';
  import SwPurposeStep from './segmentWizard/SwPurposeStep.svelte';
  import SwWifiSection from './segmentWizard/SwWifiSection.svelte';
  import SwPortsSection from './segmentWizard/SwPortsSection.svelte';
  import SwNetworkSettings from './segmentWizard/SwNetworkSettings.svelte';
  import SwAccessRules from './segmentWizard/SwAccessRules.svelte';
  import SwReviewStep from './segmentWizard/SwReviewStep.svelte';
  import { discardSegmentStagedChanges, type SegmentsSnapshot } from '../lib/segments';
  import { SEGMENT_NAME_MAX, toSlug, type Segment, type SegmentPreset } from '../lib/segmentsModel';
  import {
    STEPS,
    hasNetworkSettingsError,
    makeInitialSegment,
    presetPatch,
    radiosForEdit,
    stepErrorsFor,
    validateWizard
  } from '../lib/segmentWizard';
  import { applySegmentWizard, stagePreview } from '../lib/segmentWizardRun';
  import type { DiffLine } from '../lib/uciTx';
  import { toast } from '../lib/toast';
  import { portal } from '../lib/uiMotion';

  interface Props {
    open: boolean;
    snapshot: SegmentsSnapshot;
    editing: Segment | null;
    initialPreset?: SegmentPreset;
    onSaved: () => void;
    onClose: () => void;
  }

  let { open, snapshot, editing, initialPreset = 'iot', onSaved, onClose }: Props = $props();

  let step = $state(0);
  const blankForm = () => makeInitialSegment(snapshot, null, 'iot');
  let form = $state<Segment>(blankForm());
  let slugEdited = $state(false);
  let busy = $state(false);
  let showTech = $state(false);
  let stagedPreview = $state(false);
  let diffLines = $state<DiffLine[]>([]);

  $effect(() => {
    if (open) {
      step = 0;
      form = makeInitialSegment(snapshot, editing, initialPreset);
      slugEdited = Boolean(editing);
      showTech = false;
      stagedPreview = false;
      diffLines = [];
    }
  });

  function pickPreset(preset: SegmentPreset) {
    if (editing) return;
    Object.assign(form, presetPatch(snapshot, preset, slugEdited));
  }

  function onNameInput(val: string) {
    // maxlength already stops typing; slice also covers paste and programmatic input.
    form.name = val.slice(0, SEGMENT_NAME_MAX);
    if (!editing && !slugEdited) form.slug = toSlug(form.name);
  }

  const editRadioList = $derived(radiosForEdit(snapshot, editing));
  const validation = $derived(validateWizard(form, snapshot, editRadioList, Boolean(editing)));
  // Errors that belong to the current step (Next stays disabled until they are fixed).
  const stepErrors = $derived(stepErrorsFor(step, validation.errors));

  async function toggleTechnicalPreview() {
    showTech = !showTech;
    if (showTech && !stagedPreview) {
      busy = true;
      try {
        diffLines = await stagePreview(form, snapshot);
        stagedPreview = true;
      } catch (e: unknown) {
        toast.error((e instanceof Error && e.message) || 'Could not preview UCI diff.');
      } finally {
        busy = false;
      }
    }
  }

  async function handleApply() {
    if (validation.errors.length) {
      toast.error(validation.errors[0]!); // errors.length checked just before
      return;
    }
    busy = true;
    try {
      await applySegmentWizard({ form, editing, stagedPreview, radios: editRadioList, onSaved });
    } finally {
      busy = false;
    }
  }

  async function handleCancel() {
    if (stagedPreview) {
      busy = true;
      await discardSegmentStagedChanges();
      busy = false;
    }
    onClose();
  }

  function scrollToErrors(e: MouseEvent) {
    (e.currentTarget as HTMLElement)
      .closest('[role=dialog]')
      ?.querySelector('.sw-errors')
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
</script>

{#if open}
  <!-- Tapping outside does NOT close: on phones that discarded everything typed so far. -->
  <div class="sw-backdrop" role="presentation" use:portal>
    <div
      class="sw-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={editing ? `Edit ${editing.name}` : tr('segmentWizard.newNetworkSegment', 'New Network Segment')}
      tabindex="-1"
      use:dialogFocus
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => {
        if (e.key === 'Escape') void handleCancel();
      }}
    >
      <div class="sw-head">
        <div class="sw-head-l">
          <div class="hcard-ic tone-violet" aria-hidden="true"><Icon name="i-lan" size={19} /></div>
          <div>
            <h2>{editing ? `Edit ${editing.name}` : tr('segmentWizard.createNetworkSegment', 'Create Network Segment')}</h2>
            <div class="muted">{tr('segmentWizard.stepOf', 'Step {v} of {count} — {v2}', { v: step + 1, count: STEPS.length, v2: STEPS[step] })}</div>
          </div>
        </div>
        <button type="button" class="btn icon-only ghost" aria-label={tr('common.close', 'Close')} onclick={() => void handleCancel()}>
          ✕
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
        {#if step === 0}
          <SwPurposeStep {form} isEdit={Boolean(editing)} onPickPreset={pickPreset} {onNameInput} />
        {:else if step === 1}
          <SwWifiSection bind:form radios={snapshot.radios} radioCounts={editRadioList} />
          {#if snapshot.inventory.model !== 'none'}
            <SwPortsSection bind:form {snapshot} />
          {/if}
          <SwNetworkSettings bind:form inventory={snapshot.inventory} open={hasNetworkSettingsError(stepErrors)} />
          <SwAccessRules bind:form />

          {#if stepErrors.length}
            <div class="top-banner banner-warn sw-errors" style="margin:0;align-items:flex-start" role="status">
              <div>
                <strong>{tr('segmentWizard.toContinue', 'To continue:')}</strong>
                <ul style="margin:4px 0 0;padding-left:18px">
                  {#each stepErrors as e, i (i)}<li>{e}</li>{/each}
                </ul>
              </div>
            </div>
          {/if}
        {:else}
          <SwReviewStep
            {form}
            {editing}
            {snapshot}
            {validation}
            {busy}
            {showTech}
            {diffLines}
            onToggleTech={() => void toggleTechnicalPreview()}
          />
        {/if}
      </div>

      <div class="sw-foot">
        <button type="button" class="btn" disabled={busy} onclick={() => void handleCancel()}>{tr('common.cancel', 'Cancel')}</button>
        <div class="sw-foot-right">
          {#if step > 0}
            <button type="button" class="btn" disabled={busy} onclick={() => step--}>{tr('segmentWizard.back', 'Back')}</button>
          {/if}
          {#if step < STEPS.length - 1}
            {#if stepErrors.length}
              <!-- The list sits at the end of the scrolling body; say why Next is disabled right here. -->
              <button type="button" class="btn ghost sw-why" title={stepErrors[0]} onclick={scrollToErrors}>
                {stepErrors.length === 1 ? tr('segmentWizard.1ThingToFix', '1 thing to fix') : `${stepErrors.length} things to fix`} ↓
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
            <button
              type="button"
              class="btn primary"
              disabled={busy || validation.errors.length > 0}
              onclick={() => void handleApply()}
            >
              {busy ? tr('common.applying', 'Applying…') : editing ? tr('segmentWizard.saveApply', 'Save & apply') : tr('segmentWizard.createApply', 'Create & apply')}
            </button>
          {/if}
        </div>
      </div>
    </div>
  </div>
{/if}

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
    .sw-why {
      grid-column: 1 / -1;
    }
    .sw-foot-right > :only-child {
      grid-column: 1 / -1;
    }
    .sw-foot > .btn {
      width: 100%;
    }
  }
  :global(.sw-dialog .sw-section) {
    display: grid;
    gap: 10px;
  }
  :global(.sw-dialog .sw-section + .sw-section) {
    padding-top: 14px;
    border-top: 1px solid var(--line-soft);
  }
  :global(.sw-dialog .sw-adv) {
    margin-top: 4px;
  }
  :global(.sw-dialog .sw-adv > summary) {
    cursor: pointer;
    font-weight: 600;
    color: var(--ink-dim);
  }
  :global(.sw-dialog .sw-label) {
    font-size: 13px;
    font-weight: 600;
  }
  :global(.sw-dialog .sw-field-row) {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(175px, 100%), 1fr));
    gap: 10px;
  }
  :global(.sw-dialog .sw-field) {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12.5px;
    min-width: 0;
  }
  :global(.sw-dialog .sw-field > span) {
    font-weight: 600;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  :global(.sw-dialog .sw-field > input),
  :global(.sw-dialog .sw-field > select) {
    background: var(--panel-2);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 7px 10px;
    font: inherit;
    font-size: 13px;
    width: 100%;
    max-width: 100%;
    min-width: 0;
  }
  :global(.sw-dialog .sw-check),
  :global(.sw-dialog .sw-radio) {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    cursor: pointer;
    font-size: 13px;
  }
  :global(.sw-dialog .sw-check > input),
  :global(.sw-dialog .sw-radio > input) {
    margin-top: 3px;
    accent-color: var(--accent);
  }
  :global(.sw-dialog .sw-radio-group) {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  :global(.sw-dialog .sw-wifi-head) {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
</style>
