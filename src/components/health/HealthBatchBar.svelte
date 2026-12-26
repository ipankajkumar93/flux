<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Choose several safe fixes and apply them together.
  interface Props {
    selected: number;
    total: number;
    fixing: boolean;
    onSelectAll: () => void;
    onClear: () => void;
    onFix: () => void;
  }
  let { selected, total, fixing, onSelectAll, onClear, onFix }: Props = $props();
</script>

<div class="panel u-mb-16">
  <div class="panel-b u-flex u-items-center u-justify-space-between u-gap-12 u-flex-wrap u-p-12-18">
    <div class="u-flex u-items-center u-gap-10 u-flex-wrap">
      <span class="u-fs-13-5 u-fw-600">{tr('configHealth.batchSelection', 'Batch Selection')}</span>
      <span class="cnt-pill">
        {tr('configHealth.selected', '{count} / {count2} selected', { count: selected, count2: total })}
      </span>
      <span class="hint">
        {tr(
          'configHealth.checkFindingsBelowOrHighlight',
          'Check findings below or highlight all safe automatic fixes before applying.'
        )}
      </span>
    </div>
    <div class="u-flex u-gap-8 u-flex-wrap">
      {#if selected < total}
        <button class="btn sm" type="button" disabled={fixing} onclick={onSelectAll}>
          {tr('configHealth.selectAllSafe', 'Select All Safe ({count})', { count: total })}
        </button>
      {/if}
      {#if selected > 0}
        <button class="btn sm ghost" type="button" disabled={fixing} onclick={onClear}>
          {tr('common.clear', 'Clear')}
        </button>
        <button class="btn sm primary" type="button" disabled={fixing} onclick={onFix}>
          {fixing ? tr('common.applying', 'Applying…') : `Fix Selected (${selected})`}
        </button>
      {/if}
    </div>
  </div>
</div>
