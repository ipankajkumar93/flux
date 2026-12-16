<script lang="ts">
  // Overview: System card (router clock, CPU, RAM, storage, RAM disk); opens System & Admin.
  import { onDestroy } from 'svelte';
  import Icon from '../Icon.svelte';
  import { formatBytes, formatUptime, type BoardInfo, type HardwareTelemetry, type SysInfo } from '../../lib/net';
  import { meterTone } from '../../lib/overview';
  import { go } from '../../lib/stores';

  interface Props {
    sys: SysInfo | null;
    board: BoardInfo | null;
    hw: HardwareTelemetry;
  }

  let { sys, board, hw }: Props = $props();

  // Router wall clock: ticks locally from the last `system info` offset, no extra ubus calls.
  let nowMs = $state(Date.now());
  const clockTimer = setInterval(() => {
    nowMs = Date.now();
  }, 1000);
  onDestroy(() => clearInterval(clockTimer));
  // localtime already includes the router's UTC offset, so format it as UTC to get router-local time.
  const routerClock = $derived(
    sys?.routerClockOffsetSec != null ? new Date(nowMs + sys.routerClockOffsetSec * 1000) : null
  );
  const routerTimeText = $derived(
    routerClock ? routerClock.toLocaleTimeString([], { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' }) : ''
  );
  const routerDateText = $derived(
    routerClock
      ? routerClock.toLocaleDateString([], { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
      : ''
  );
</script>

<button class="hcard" type="button" onclick={() => go('admin')}>
  <div class="hcard-top">
    <div class="hcard-id">
      <span class="hcard-ic tone-slate"><Icon name="i-admin" size={18} /></span>
      <span class="hcard-title">System</span>
    </div>
    <span class="chip mono" style="margin:0">
      {hw.tempC != null ? `${hw.tempC}°C · ` : ''}{formatUptime(sys?.uptimeSec ?? 0)}
    </span>
  </div>
  <div class="hcard-meters">
    {#if routerClock}
      <div class="hmeter hclock" title="Current time on the router, in its configured time zone">
        <span class="ml">Time</span>
        <span class="hclock-v">
          <Icon name="i-clock" size={12} /><b class="mono">{routerTimeText}</b><span>{routerDateText}</span>
        </span>
      </div>
    {/if}
    <div class="hmeter">
      <span class="ml">CPU</span>
      {#if sys?.cpuUsedPct != null}
        <div class="mbar"><i class={meterTone(sys.cpuUsedPct)} style="width:{sys.cpuUsedPct}%"></i></div>
        <span class="mv mono">{sys.cpuUsedPct}%</span>
      {:else if sys?.load1 != null}
        <div class="mbar"><i class="ok" style="width:{Math.min(100, Math.round(sys.load1 * 25))}%"></i></div>
        <span class="mv mono">{sys.load1.toFixed(2)}</span>
      {:else}
        <div class="mbar"><i class="ok" style="width:0%"></i></div>
        <span class="mv mono">—</span>
      {/if}
    </div>
    <div class="hmeter">
      <span class="ml">RAM</span>
      <div class="mbar"><i class={meterTone(sys?.memUsedPct)} style="width:{sys?.memUsedPct ?? 0}%"></i></div>
      <span class="mv mono">{sys?.memUsedPct ?? 0}%</span>
    </div>
    {#if sys?.storageTotalKb != null && sys?.storageUsedPct != null}
      <div class="hmeter">
        <span class="ml">Storage</span>
        <div class="mbar"><i class={meterTone(sys.storageUsedPct)} style="width:{sys.storageUsedPct}%"></i></div>
        <span class="mv mono">{sys.storageUsedPct}%</span>
      </div>
    {/if}
    {#if sys?.tmpTotalKb != null && sys?.tmpUsedPct != null}
      <div
        class="hmeter"
        title="RAM disk (/tmp): temporary space in memory for logs, DHCP leases and package downloads. {formatBytes(
          (sys.tmpUsedKb ?? 0) * 1024
        )} used of {formatBytes(sys.tmpTotalKb * 1024)}. It is cleared on reboot."
      >
        <span class="ml">RAM disk</span>
        <div
          class="mbar"
          role="meter"
          aria-label="RAM disk (/tmp) usage"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={sys.tmpUsedPct}
        >
          <i class={meterTone(sys.tmpUsedPct)} style="width:{sys.tmpUsedPct}%"></i>
        </div>
        <span class="mv mono">{sys.tmpUsedPct}%</span>
      </div>
    {/if}
  </div>
  <div class="hcard-foot">
    <span class="hcard-sub">
      {#if sys?.storageTotalKb != null && sys?.storageFreeKb != null}
        {formatBytes(sys.storageFreeKb * 1024)} free of {formatBytes(sys.storageTotalKb * 1024)}
      {:else}
        {board?.firmware || 'Router system & admin'}
      {/if}
    </span>
    <span class="hcard-chev" aria-hidden="true">›</span>
  </div>
</button>
