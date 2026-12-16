<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Bar chart of the last 14 speed test runs (oldest first).
  import { tipAlign } from '../../lib/chartTip';
  import type { SpeedTestResult } from '../../lib/monitor';
  import { barPct, chartPeak, chartRuns, fmtDay, fmtTs } from '../../lib/speedUptimeView';
  import BarTip from '../BarTip.svelte';

  interface Props {
    results: SpeedTestResult[];
  }
  let { results }: Props = $props();

  const runs = $derived(chartRuns(results));
  const peak = $derived(chartPeak(runs));
</script>

{#if runs.length}
  <div class="sp-legend hint">
    <span><i class="lg" style="background:var(--rate-down)"></i> {tr('common.downloadMbps', 'Download (Mbps)')}</span>
    <span><i class="lg" style="background:var(--rate-up)"></i> {tr('common.uploadMbps', 'Upload (Mbps)')}</span>
  </div>
  <div class="sp-chart" role="group" aria-label={tr('speedChart.speedTestHistory', 'Speed test history')}>
    {#each runs as r, idx (idx)}
      <button
        type="button"
        class="sp-col has-tip"
        aria-label={`${fmtTs(r.ts)}: download ${r.downMbps.toFixed(1)} Mbps, upload ${r.upMbps.toFixed(1)} Mbps`}
      >
        <BarTip
          label={fmtTs(r.ts)}
          down={`${r.downMbps.toFixed(1)} Mbps`}
          up={`${r.upMbps.toFixed(1)} Mbps`}
          align={tipAlign(idx, runs.length)}
        />
        <div class="sp-bars">
          <i class="dn" style="height:{barPct(r.downMbps, peak)}%"></i>
          <i class="up" style="height:{barPct(r.upMbps, peak)}%"></i>
        </div>
        <b>{Math.round(r.downMbps)}</b>
        <span class="hint">{fmtDay(r.ts)}</span>
      </button>
    {/each}
  </div>
{/if}

<style>
  .sp-legend {
    display: flex;
    justify-content: flex-end;
    gap: 14px;
    margin-bottom: 10px;
    font-size: 12px;
  }
  .sp-chart {
    display: flex;
    align-items: flex-end;
    gap: 10px;
    height: 150px;
    padding: 6px 2px 0;
    overflow-x: auto;
  }
  .sp-col {
    all: unset;
    position: relative;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    min-width: 34px;
    flex: 1;
    font-size: 11.5px;
  }
  .sp-bars {
    width: 100%;
    max-width: 30px;
    height: 104px;
    display: flex;
    align-items: flex-end;
    gap: 3px;
    padding: 3px;
    border-radius: 8px;
    background: var(--panel-2);
    border: 1px solid var(--line-soft);
  }
  .sp-bars i {
    flex: 1;
    display: block;
    border-radius: 3px 3px 0 0;
    transition: height 0.3s;
  }
  .sp-bars i.dn {
    background: var(--rate-down);
  }
  .sp-bars i.up {
    background: var(--rate-up);
  }
</style>
