<script lang="ts">
  // Internet downtime log: WAN drops / recoveries (table on desktop, cards on mobile), export and clear.
  import { formatDuration, type WanEvent } from '../../lib/monitor';
  import { fmtTs } from '../../lib/speedUptimeView';
  import { session } from '../../lib/stores';
  import Help from '../Help.svelte';

  interface Props {
    events: WanEvent[];
    outageCount: number;
    onExport: () => void;
    onClear: () => void;
  }
  let { events, outageCount, onExport, onClear }: Props = $props();
</script>

{#snippet actionChip(ev: WanEvent)}
  <span class="statechip {ev.action === 'down' ? 'st-paused' : 'st-ok'}">
    {ev.action === 'down' ? 'Disconnected' : 'Connected'}
  </span>
{/snippet}

<div class="panel" style="margin-bottom:18px">
  <div class="panel-h">
    <h2>
      Internet Downtime Log <Help
        text="Records netifd WAN interface drops/recoveries automatically plus upstream outages if Active Connectivity Probe is enabled below."
      />
    </h2>
    <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
      <span class="statechip {outageCount > 0 ? 'st-paused' : 'st-ok'}">
        {events.length}
        {events.length === 1 ? 'event' : 'events'}
      </span>
      {#if events.length}
        <button class="btn sm" type="button" onclick={onExport}>Export CSV</button>
        {#if !$session.readOnly}
          <button class="btn sm ghost" type="button" onclick={onClear}>Clear</button>
        {/if}
      {/if}
    </div>
  </div>

  {#if events.length}
    <div class="tbl-desktop" style="overflow-x:auto">
      <table class="clients">
        <thead><tr><th>Time</th><th>Event</th><th>Interface</th><th>Outage Duration</th><th>Details</th></tr></thead>
        <tbody>
          {#each events as ev, i (i)}
            <tr style="cursor:default">
              <td class="mono">{fmtTs(ev.ts)}</td>
              <td>{@render actionChip(ev)}</td>
              <td class="mono">{ev.iface} <span class="hint">({ev.source || 'hotplug'})</span></td>
              <td class="mono">{ev.action === 'up' && ev.durationSec > 0 ? formatDuration(ev.durationSec) : '—'}</td>
              <td class="mono hint">
                {ev.ip || '—'}{ev.latencyMs != null && ev.latencyMs > 0 ? ` · ${ev.latencyMs.toFixed(1)} ms` : ''}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <div class="mcard-list">
      {#each events as ev, i (i)}
        <div class="mcard">
          <div class="mcard-h">
            <div>
              <b class="mono">{ev.iface}</b>
              <div class="hint mono">{fmtTs(ev.ts)}</div>
            </div>
            {@render actionChip(ev)}
          </div>
          <div class="mcard-meta mono">
            <span>Source: {ev.source || 'hotplug'}</span>
            {#if ev.action === 'up' && ev.durationSec > 0}<span>Outage: {formatDuration(ev.durationSec)}</span>{/if}
            {#if ev.ip}<span>{ev.ip}</span>{/if}
          </div>
        </div>
      {/each}
    </div>
  {:else}
    <div class="panel-b"><p class="hint" style="margin:0">No WAN drops or probe outages recorded since boot.</p></div>
  {/if}
</div>
