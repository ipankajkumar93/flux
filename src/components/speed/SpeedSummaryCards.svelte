<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Internet availability and latest speed test cards.
  import { formatDuration, type DowntimeSummary, type MonitorSnapshot } from '../../lib/monitor';
  import { fmtTs } from '../../lib/speedUptimeView';
  import Icon from '../Icon.svelte';
  import PrivateNumbers from '../PrivateNumbers.svelte';

  interface Props {
    snap: MonitorSnapshot;
    summary: DowntimeSummary;
    lastProbeMsg: string;
  }
  let { snap, summary, lastProbeMsg }: Props = $props();

  const online = $derived(snap.wanUp && !summary.currentlyDown);
  const latestSpeed = $derived(snap.results[0] ?? null);
</script>

<div class="home-cards u-cols-repeat-auto-fit-minmax-min-260-100p-1fr u-mb-18">
  <div class="hcard u-cursor-default">
    <div class="hcard-top">
      <div class="hcard-id">
        <span class="hcard-ic {online ? 'tone-good' : 'tone-crit'}"><Icon name="i-wan" size={18} /></span>
        <span class="hcard-title">{tr('speedSummaryCards.internetAvailability', 'Internet Availability')}</span>
      </div>
      <span class="statechip {online ? 'st-ok' : 'st-paused'}">
        {online ? tr('common.online', 'Online') : tr('common.offline', 'Offline')}
      </span>
    </div>
    <div>
      <div class="hcard-hero">
        <span class="hero-main mono">
          {summary.availabilityPct != null ? `${summary.availabilityPct.toFixed(2)}%` : '100%'}
        </span>
      </div>
      <div class="hcard-sub u-mt-4">
        {tr('speedSummaryCards.outageLogged', '{outageCount} outage{v} logged', { outageCount: summary.outageCount, v: summary.outageCount === 1 ? '' : 's' })}
      </div>
    </div>
    <div class="hcard-foot">
      <span class="hcard-sub mono">
        {#if summary.totalDowntimeSec > 0}
          {tr('speedSummaryCards.totalDowntime', 'Total downtime {time}', { time: formatDuration(summary.totalDowntimeSec) })}
        {:else if lastProbeMsg}
          {lastProbeMsg}
        {:else}
          <PrivateNumbers text={`Up ${formatDuration(snap.wanUptimeSec)}`} />
        {/if}
      </span>
    </div>
  </div>

  <div class="hcard u-cursor-default">
    <div class="hcard-top">
      <div class="hcard-id">
        <span class="hcard-ic tone-violet"><Icon name="i-gauge" size={18} /></span>
        <span class="hcard-title">{tr('speedSummaryCards.latestSpeedTest', 'Latest Speed Test')}</span>
      </div>
      <span class="chip mono u-m-0">
        {latestSpeed ? latestSpeed.backend : (snap.preferredBackend ?? tr('speedSummaryCards.noTool', 'no tool'))}
      </span>
    </div>
    <div class="hcard-split">
      <div class="hcard-stat down">
        <div class="sk">{tr('common.download', 'Download')}</div>
        <div class="sv mono">{latestSpeed ? latestSpeed.downMbps.toFixed(1) : '—'}<small>{tr('common.mbps', 'Mbps')}</small></div>
      </div>
      <div class="hcard-stat up">
        <div class="sk">{tr('common.upload', 'Upload')}</div>
        <div class="sv mono">{latestSpeed ? latestSpeed.upMbps.toFixed(1) : '—'}<small>{tr('common.mbps', 'Mbps')}</small></div>
      </div>
    </div>
    <div class="hcard-foot">
      <span class="hcard-sub mono">
        {#if latestSpeed}
          {latestSpeed.loadedPingMs > 0
            ? `Loaded latency ${latestSpeed.loadedPingMs.toFixed(1)} ms`
            : `Ping ${latestSpeed.pingMs.toFixed(1)} ms`} · {fmtTs(latestSpeed.ts)}
        {:else}
          {tr('speedSummaryCards.runASpeedTestTo', 'Run a speed test to establish a baseline')}
        {/if}
      </span>
    </div>
  </div>
</div>
