<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Above the chart: no test tool installed, a test in progress, or why the last one failed.
  import { go } from '../../lib/stores';
  import Notice from '../Notice.svelte';

  interface Props {
    hasTool: boolean;
    busy: boolean;
    phase: string;
    error: string;
    /** Router CPU busy % sampled during the newest speed test (SPD-01). */
    latestCpuPct?: number | undefined;
    /** SQM shaping active on the router (SPD-03). */
    sqmActive?: boolean | undefined;
    /** The built-in HTTPS test can be offered after another tool failed. */
    httpFallback: boolean;
    onRunHttp: () => void;
  }
  let { hasTool, busy, phase, error, latestCpuPct, sqmActive, httpFallback, onRunHttp }: Props = $props();
</script>

{#if !hasTool}
  <Notice>
    <b>{tr('speedUptime.noSpeedTestToolFound', 'No speed test tool found.')}</b>
    {tr('common.install', 'Install')} <span class="mono">{tr('speedUptime.curl', 'curl')}</span>
    {tr('speedUptime.recommendedForCloudflareHttpsTests', '(recommended for Cloudflare HTTPS tests),')}
    <span class="mono">{tr('speedUptime.speedtestNetperf', 'speedtest-netperf')}</span>{tr('speedUptime.or', ', or')}
    <span class="mono">{tr('speedUptime.iperf3', 'iperf3')}</span>
    {tr('speedUptime.fromSoftware', 'from Software.')}
    {#snippet action()}
      <button class="btn sm" type="button" onclick={() => go('software')}>
        {tr('common.openSoftware', 'Open Software ›')}
      </button>
    {/snippet}
  </Notice>
{:else if busy}
  <Notice tone="info" role="status">
    <b>{tr('speedUptime.running', 'Running')}</b>
    {phase || tr('speedUptime.measuringDownloadUploadLatency', 'Measuring download, upload & latency…')}
  </Notice>
{:else if error}
  <Notice>
    <b>{tr('speedUptime.speedTestFailed', 'Speed test failed:')}</b> {error}
    {#snippet action()}
      {#if httpFallback}
        <button class="btn sm" type="button" onclick={onRunHttp}>
          {tr('speedUptime.runBuiltInHttpsTest', 'Run Built-in HTTPS Test')}
        </button>
      {/if}
    {/snippet}
  </Notice>
{/if}
{#if !busy && sqmActive}
  <Notice tone="info">
    <b>{tr('speedUptime.sqmLimitingTitle', 'SQM is active.')}</b>
    {tr('speedUptime.sqmLimitingBody', 'Results are capped by your configured SQM bandwidth limits.')}
  </Notice>
{/if}
{#if !busy && latestCpuPct !== undefined && latestCpuPct >= 85}
  <Notice tone="info">
    <b>{tr('speedUptime.cpuLimitingTitle', 'Router CPU was busy ({pct}%).', { pct: latestCpuPct })}</b>
    {tr('speedUptime.cpuLimitingBody', 'The processor may have limited the last speed test result.')}
  </Notice>
{/if}
