<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Segment wizard step 1: what the network is for (new segments only) and its name.
  import Icon from '../Icon.svelte';
  import { PRESET_DEFAULTS, SEGMENT_NAME_MAX, type Segment, type SegmentPreset } from '../../lib/segmentsModel';
  import { PRESET_ORDER, PRESET_VISUAL } from '../../lib/segmentWizard';

  interface Props {
    form: Segment;
    isEdit: boolean;
    onPickPreset: (preset: SegmentPreset) => void;
    onNameInput: (val: string) => void;
  }

  let { form, isEdit, onPickPreset, onNameInput }: Props = $props();
</script>

{#if !isEdit}
  <div class="sw-label">{tr('swPurposeStep.whatWillThisNetworkBe', 'What will this network be used for?')}</div>
  <div class="sw-presets">
    {#each PRESET_ORDER as key (key)}
      {@const p = PRESET_DEFAULTS[key]}
      {@const vis = PRESET_VISUAL[key]}
      <button type="button" class="sw-preset" class:selected={form.preset === key} onclick={() => onPickPreset(key)}>
        <div class="sw-preset-top">
          <span class="hcard-ic {vis.tone}" aria-hidden="true"><Icon name={vis.icon} size={17} /></span>
          <strong>{p.label}</strong>
        </div>
        <span>{p.desc}</span>
      </button>
    {/each}
  </div>
{/if}

<div class="sw-field-row">
  <label class="sw-field">
    <span>{tr('swPurposeStep.networkName', 'Network Name')}</span>
    <input
      type="text"
      value={form.name}
      maxlength={SEGMENT_NAME_MAX}
      aria-describedby="sw-name-count"
      oninput={(e) => onNameInput((e.target as HTMLInputElement).value)}
      placeholder={tr('swPurposeStep.eGIotGuestCameras', 'e.g. IoT, Guest, Cameras')}
    />
    <small id="sw-name-count" class="sw-count" class:max={form.name.length >= SEGMENT_NAME_MAX} aria-live="polite">
      {#if form.name.length >= SEGMENT_NAME_MAX}
        {tr('swPurposeStep.maximumCharactersReached', 'Maximum {SEGMENT_NAME_MAX} characters reached', { SEGMENT_NAME_MAX })}
      {:else}
        {form.name.length}/{SEGMENT_NAME_MAX}
      {/if}
    </small>
  </label>
</div>

<style>
  .sw-count {
    color: var(--muted);
    font-size: 12px;
    text-align: right;
  }
  .sw-count.max {
    color: var(--warn-text);
    font-weight: 600;
  }
  .sw-presets {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(185px, 100%), 1fr));
    gap: 10px;
  }
  .sw-preset {
    text-align: left;
    padding: 12px 14px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    color: var(--ink);
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font: inherit;
    transition:
      border-color 0.15s,
      background 0.15s;
  }
  .sw-preset:hover {
    border-color: var(--accent);
    background: var(--hover-bg);
  }
  .sw-preset.selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
    background: color-mix(in srgb, var(--accent-soft) 50%, var(--panel-2));
  }
  .sw-preset-top {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .sw-preset-top .hcard-ic {
    width: 32px;
    height: 32px;
    border-radius: 9px;
  }
  .sw-preset strong {
    font-size: 14px;
  }
  .sw-preset span {
    font-size: 12px;
    color: var(--ink-dim);
    line-height: 1.35;
  }
</style>
