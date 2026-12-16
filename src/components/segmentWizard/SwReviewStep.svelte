<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Segment wizard step 3: who loses the Main LAN, summary, errors/warnings, optional staged UCI diff.
  import Icon from '../Icon.svelte';
  import type { SegmentsSnapshot } from '../../lib/segments';
  import { collectOwnedSections, type Segment, type ValidationResult } from '../../lib/segmentsModel';
  import type { DiffLine } from '../../lib/uciTx';
  import { PRESET_VISUAL, movedDevices, reviewRows } from '../../lib/segmentWizard';

  interface Props {
    form: Segment;
    editing: Segment | null;
    snapshot: SegmentsSnapshot;
    validation: ValidationResult;
    busy: boolean;
    showTech: boolean;
    diffLines: DiffLine[];
    onToggleTech: () => void;
  }

  let { form, editing, snapshot, validation, busy, showTech, diffLines, onToggleTech }: Props = $props();

  const moved = $derived(movedDevices(form.ports, snapshot.mgmtUntaggedPorts, snapshot.portDevices));
  const rows = $derived(reviewRows(form));
  const visual = $derived(PRESET_VISUAL[form.preset]);
</script>

<div class="sw-review">
  {#if moved.length}
    <div class="top-banner banner-warn" role="alert" style="margin:0;align-items:flex-start">
      <div>
        <strong>{tr('swReviewStep.theseDevicesWillLoseThe', 'These devices will lose the Main LAN:')}</strong>
        <ul style="margin:4px 0 0;padding-left:18px">
          {#each moved as d, i (i)}<li>{d.port.toUpperCase()}: {d.label}</li>{/each}
        </ul>
        <span class="muted" style="font-size:12px">
          {tr('swReviewStep.ifOneOfThemIs', 'If one of them is the computer you are using, you will not be able to confirm and the router restores the previous ports after 60 seconds.')}
        </span>
      </div>
    </div>
  {/if}
  <div class="sw-summary-card">
    <div class="sw-sum-head">
      <div class="sw-sum-title">
        <span class="hcard-ic {visual.tone}" aria-hidden="true"><Icon name={visual.icon} size={18} /></span>
        <div>
          <h3>{form.name || tr('swReviewStep.unnamedNetwork', 'Unnamed Network')}</h3>
          <span class="muted">{tr('swReviewStep.uciPrefix', 'UCI prefix')} <code>seg_{form.slug}</code></span>
        </div>
      </div>
      <span class="statechip {form.internetAccess ? 'st-ok' : 'st-sched'}">
        {form.internetAccess ? tr('swReviewStep.internetAllowed', 'Internet Allowed') : tr('swReviewStep.localOnly', 'Local Only')}
      </span>
    </div>
    <div class="ro-box">
      {#each rows as r (r.tag)}
        <div class="ro-row">
          <span class="ro-tag">{r.tag}</span>
          <span class="ro-val" class:mono={r.mono}>{r.value}</span>
        </div>
      {/each}
    </div>
  </div>

  {#if validation.errors.length}
    <div class="top-banner banner-crit" style="margin:0;align-items:flex-start">
      <div>
        <strong>{tr('swReviewStep.fixBeforeApplying', 'Fix before applying:')}</strong>
        <ul style="margin:4px 0 0;padding-left:18px">
          {#each validation.errors as e, i (i)}<li>{e}</li>{/each}
        </ul>
      </div>
    </div>
  {/if}

  {#if validation.warnings.length}
    <div class="top-banner banner-warn" style="margin:0;align-items:flex-start">
      <ul style="margin:0;padding-left:18px">
        {#each validation.warnings as w, i (i)}<li>{w}</li>{/each}
      </ul>
    </div>
  {/if}

  {#if editing}
    {@const owned = collectOwnedSections(editing.slug, snapshot.uci)}
    <div class="muted" style="font-size:12px;">
      {tr('swReviewStep.updatesManagedSections', 'Updates managed sections: {v}.', { v: [...owned.network, ...owned.dhcp, ...owned.wireless, ...owned.firewall].join(', ') })}
    </div>
  {/if}

  <button type="button" class="link-btn" disabled={busy} onclick={onToggleTech}>
    {tr('swReviewStep.technicalDetailsStageInspectUci', '{v} Technical Details (stage & inspect UCI diff)', { v: showTech ? 'Hide' : 'Show' })}
  </button>

  {#if showTech}
    <div class="sw-diff">
      {#if !diffLines.length}
        <div class="muted">{tr('swReviewStep.noStagedChangesGeneratedYet', 'No staged changes generated yet.')}</div>
      {:else}
        {#each diffLines as d, i (i)}
          <div><code>{d.summary}</code></div>
        {/each}
      {/if}
    </div>
  {/if}
</div>

<style>
  .sw-review {
    display: flex;
    flex-direction: column;
    gap: 10px;
    font-size: 13px;
  }
  .sw-summary-card {
    padding: 14px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .sw-sum-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .sw-sum-title {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .sw-sum-title h3 {
    margin: 0 0 2px;
    font-size: 15.5px;
  }
  .sw-sum-title .hcard-ic {
    width: 34px;
    height: 34px;
    border-radius: 9px;
  }
  .link-btn {
    align-self: flex-start;
    background: none;
    border: none;
    padding: 0;
    color: var(--accent);
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    text-decoration: underline;
  }
  .sw-diff {
    max-height: 170px;
    overflow: auto;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--panel-2);
    border: 1px solid var(--line);
    font-size: 11.5px;
  }
</style>
