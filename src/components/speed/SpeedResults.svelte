<script lang="ts">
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
  <div class="tbl-desktop" style="overflow-x:auto">
    <table class="clients">
      <thead><tr><th>Date</th><th>Download</th><th>Upload</th><th>Latency</th><th>Tool / Server</th></tr></thead>
      <tbody>
        {#each results as r, i (i)}
          <tr style="cursor:default">
            <td class="mono">{fmtTs(r.ts)}</td>
            <td class="mono"><b>↓ {r.downMbps.toFixed(1)} Mbps</b></td>
            <td class="mono">↑ {r.upMbps.toFixed(1)} Mbps</td>
            <td class="mono hint">{latency(r, '')}</td>
            <td class="mono hint">{r.backend} · {r.server}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  <div class="mcard-list">
    {#each results as r, i (i)}
      <div class="mcard">
        <div class="mcard-h">
          <b class="mono">↓ {r.downMbps.toFixed(1)} / ↑ {r.upMbps.toFixed(1)} Mbps</b>
          <span class="chip mono">{r.backend}</span>
        </div>
        <div class="mcard-meta mono">
          <span>{fmtTs(r.ts)}</span>
          <span>{latency(r, ' ping')}</span>
          <span>{r.server}</span>
        </div>
      </div>
    {/each}
  </div>
{:else if hasTool}
  <div class="panel-b" style="padding-top:0">
    <p class="hint" style="margin:0">No speed test runs recorded yet. Click <b>Run speed test</b> above.</p>
  </div>
{/if}
