<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { tr } from '../lib/i18n';
  // Network segment wizard: Purpose → Connect (Wi-Fi, ports, network settings, access rules) → Review,
  // applied under a 60 s router rollback. Steps live in ./segmentWizard/, logic in lib/segmentWizard*.ts.
  import SwDialog from './segmentWizard/SwDialog.svelte';
  import SwPurposeStep from './segmentWizard/SwPurposeStep.svelte';
  import SwWifiSection from './segmentWizard/SwWifiSection.svelte';
  import SwPortsSection from './segmentWizard/SwPortsSection.svelte';
  import SwNetworkSettings from './segmentWizard/SwNetworkSettings.svelte';
  import SwAccessRules from './segmentWizard/SwAccessRules.svelte';
  import SwReviewStep from './segmentWizard/SwReviewStep.svelte';
  import { discardSegmentStagedChanges, type SegmentsSnapshot } from '../lib/segments';
  import { SEGMENT_NAME_MAX, toSlug, type Segment, type SegmentPreset } from '../lib/segmentsModel';
  import {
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
  import Notice from './Notice.svelte';

  interface Props {
    open: boolean;
    snapshot: SegmentsSnapshot;
    editing: Segment | null;
    initialPreset?: SegmentPreset;
    onSaved: () => void;
    /** The router kept or undid it later: only read again, this window may be open for the next segment. */
    onSettled: () => void;
    onClose: () => void;
  }

  let { open, snapshot, editing, initialPreset = 'iot', onSaved, onSettled, onClose }: Props = $props();

  let step = $state(0);
  const blankForm = () => makeInitialSegment(snapshot, null, 'iot');
  let form = $state<Segment>(blankForm());
  let slugEdited = $state(false);
  let busy = $state(false);
  let showTech = $state(false);
  let stagedPreview = $state(false);
  let diffLines = $state<DiffLine[]>([]);

  function start() {
    step = 0;
    form = makeInitialSegment(snapshot, editing, initialPreset);
    slugEdited = Boolean(editing);
    showTech = false;
    stagedPreview = false;
    diffLines = [];
  }
  // Only when it opens: the page reads the router again behind it, and what was typed must stay.
  $effect(() => {
    if (open) untrack(start);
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
      const ok = await applySegmentWizard({ form, editing, stagedPreview, radios: editRadioList, onSaved, onSettled });
      if (ok) stagedPreview = false;
    } finally {
      busy = false;
    }
  }

  async function handleCancel() {
    if (stagedPreview) {
      stagedPreview = false;
      busy = true;
      await discardSegmentStagedChanges().catch(() => {});
      busy = false;
    }
    onClose();
  }

  onDestroy(() => {
    if (stagedPreview) void discardSegmentStagedChanges().catch(() => {});
  });
</script>

{#if open}
  <SwDialog
    bind:step
    editing={editing?.name ?? ''}
    {stepErrors}
    canApply={!validation.errors.length}
    {busy}
    onCancel={() => void handleCancel()}
    onApply={() => void handleApply()}
  >
    {#if step === 0}
      <SwPurposeStep {form} isEdit={Boolean(editing)} onPickPreset={pickPreset} {onNameInput} />
    {:else if step === 1}
      <SwWifiSection bind:form radios={snapshot.radios} radioCounts={editRadioList} />
      {#if snapshot.inventory.model !== 'none'}
        <SwPortsSection bind:form {snapshot} />
      {/if}
      <SwNetworkSettings bind:form inventory={snapshot.inventory} open={hasNetworkSettingsError(stepErrors)} />
      <SwAccessRules bind:form />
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
    {#if step < 2 && stepErrors.length}
      <Notice class="u-m-0 sw-errors" role="status">
        <strong>{tr('segmentWizard.toContinue', 'To continue:')}</strong>
        <ul class="u-m-4-0-0 u-pl-18">
          {#each stepErrors as e, i (i)}<li>{e}</li>{/each}
        </ul>
      </Notice>
    {/if}
  </SwDialog>
{/if}
