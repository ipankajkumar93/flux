<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Starting points shown while no segment exists yet.
  import type { SegmentPreset } from '../../lib/segmentsModel';
  import { QUICK_TEMPLATES } from '../../lib/segmentsView';
  import { session } from '../../lib/stores';
  import Icon from '../Icon.svelte';

  interface Props {
    onPick: (preset: SegmentPreset) => void;
  }
  let { onPick }: Props = $props();
</script>

<div class="panel seg-gap">
  <div class="panel-h">
    <h2>{tr('segmentQuickTemplates.quickTemplates', 'Quick Templates')}</h2>
    <span class="sub">{tr('segmentQuickTemplates.pickAStartingPoint', 'Pick a starting point')}</span>
  </div>
  <div class="panel-b">
    <div class="seg-presets">
      {#each QUICK_TEMPLATES as t (t.key)}
        <button type="button" class="seg-preset-btn" disabled={$session.readOnly} onclick={() => onPick(t.key)}>
          <div class="seg-preset-top">
            <div class="seg-preset-lbl">
              <span class="hcard-ic {t.tone}" aria-hidden="true"><Icon name={t.icon} size={17} /></span>
              <strong>{t.title}</strong>
            </div>
            <span class="seg-tag">{t.tag}</span>
          </div>
          <span>{t.blurb}</span>
        </button>
      {/each}
    </div>
  </div>
</div>

<style>
  .seg-gap {
    margin-bottom: 18px;
  }
  .seg-presets {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(210px, 100%), 1fr));
    gap: 10px;
  }
  .seg-preset-btn {
    text-align: left;
    padding: 13px 15px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    color: var(--ink);
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font: inherit;
    transition: 0.15s;
  }
  .seg-preset-btn:hover {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
    background: var(--hover-bg);
  }
  .seg-preset-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .seg-preset-lbl {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .seg-preset-lbl .hcard-ic {
    width: 32px;
    height: 32px;
    border-radius: 9px;
  }
  .seg-preset-top strong {
    font-size: 15px;
  }
  .seg-tag {
    font-size: 11.5px;
    font-weight: 700;
    font-family: var(--font-body);
    color: var(--accent-deep);
    background: var(--accent-soft);
    padding: 2px 7px;
    border-radius: 999px;
  }
  :global(:root[data-theme='dark']) .seg-tag {
    color: var(--accent-text);
  }
  .seg-preset-btn > span {
    font-size: 13px;
    color: var(--muted);
  }
</style>
