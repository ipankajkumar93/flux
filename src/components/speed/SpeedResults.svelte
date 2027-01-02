<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Every speed test run: table on desktop, cards on mobile.
  import type { SpeedTestResult } from '../../lib/monitor';
  import { fmtTs } from '../../lib/speedUptimeView';

  interface Props {
    results: SpeedTestResult[];
    hasTool: boolean;
  }
  let { results, hasTool }: Props = $props();

  const latency = (r: SpeedTestResult, idle: string) =>
    r.loadedPingMs > 0 ? `${r.loadedPingMs.toFixed(1)} ms loaded` : `${r.pingMs.toFixed(1)} ms${idle}`;
</script>

{#if results.length}
  <div class="tbl-desktop u-ox-auto">
    <table class="clients">
      <thead><tr><th>{tr('speedResults.date', 'Date')}</th><th>{tr('common.download', 'Download')}</th><th>{tr('common.upload', 'Upload')}</th><th>{tr('speedResults.latency', 'Latency')}</th><th>{tr('speedResults.toolServer', 'Tool / Server')}</th></tr></thead>
      <tbody>
        {#each results as r, i (i)}
          <tr class="u-cursor-default">
            <td class="mono">{fmtTs(r.ts)}</td>
            <td class="mono"><b>{tr('speedResults.mbps3', '↓ {v} Mbps', { v: r.downMbps.toFixed(1) })}</b></td>
            <td class="mono">{tr('speedResults.mbps2', '↑ {v} Mbps', { v: r.upMbps.toFixed(1) })}</td>
            <td class="mono hint">{latency(r, '')}</td>
            <td class="mono hint">{r.backend} · {r.server}{r.iface ? ` · ${r.iface}` : ''}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  <div class="mcard-list">
    {#each results as r, i (i)}
      <div class="mcard">
        <div class="mcard-h">
          <b class="mono">{tr('speedResults.mbps', '↓ {v} / ↑ {v2} Mbps', { v: r.downMbps.toFixed(1), v2: r.upMbps.toFixed(1) })}</b>
          <span class="chip mono">{r.backend}</span>
        </div>
        <div class="mcard-meta mono">
          <span>{fmtTs(r.ts)}</span>
          <span>{latency(r, ' ping')}</span>
          <span>{r.server}{r.iface ? ` · ${r.iface}` : ''}</span>
        </div>
      </div>
    {/each}
  </div>
{:else if hasTool}
  <div class="panel-b u-pt-0">
    <p class="hint u-m-0">{tr('speedResults.noSpeedTestRunsRecorded', 'No speed test runs recorded yet. Click')} <b>{tr('speedResults.runSpeedTest', 'Run speed test')}</b> {tr('speedResults.above', 'above.')}</p>
  </div>
{/if}
