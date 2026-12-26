<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Above the chart: no test tool installed, a test in progress, or why the last one failed.
  import { go } from '../../lib/stores';

  interface Props {
    hasTool: boolean;
    busy: boolean;
    phase: string;
    error: string;
    /** The built-in HTTPS test can be offered after another tool failed. */
    httpFallback: boolean;
    onRunHttp: () => void;
  }
  let { hasTool, busy, phase, error, httpFallback, onRunHttp }: Props = $props();
</script>

{#if !hasTool}
  <div class="caution u-mb-14 u-justify-space-between u-flex-wrap u-gap-12">
    <span>
      <b>{tr('speedUptime.noSpeedTestToolFound', 'No speed test tool found.')}</b>
      {tr('common.install', 'Install')} <span class="mono">{tr('speedUptime.curl', 'curl')}</span>
      {tr('speedUptime.recommendedForCloudflareHttpsTests', '(recommended for Cloudflare HTTPS tests),')}
      <span class="mono">{tr('speedUptime.speedtestNetperf', 'speedtest-netperf')}</span>{tr('speedUptime.or', ', or')}
      <span class="mono">{tr('speedUptime.iperf3', 'iperf3')}</span>
      {tr('speedUptime.fromSoftware', 'from Software.')}
    </span>
    <button class="btn sm primary" type="button" onclick={() => go('software')}>
      {tr('common.openSoftware', 'Open Software ›')}
    </button>
  </div>
{:else if busy}
  <div class="ro-box u-mb-14">
    <div class="ro-row">
      <span class="ro-tag">{tr('speedUptime.running', 'Running')}</span><span class="ro-val">
        {phase || tr('speedUptime.measuringDownloadUploadLatency', 'Measuring download, upload & latency…')}
      </span>
    </div>
  </div>
{:else if error}
  <div class="caution u-mb-14 u-justify-space-between u-flex-wrap u-gap-12">
    <span><b>{tr('speedUptime.speedTestFailed', 'Speed test failed:')}</b> {error}</span>
    {#if httpFallback}
      <button class="btn sm primary" type="button" onclick={onRunHttp}>
        {tr('speedUptime.runBuiltInHttpsTest', 'Run Built-in HTTPS Test')}
      </button>
    {/if}
  </div>
{/if}
