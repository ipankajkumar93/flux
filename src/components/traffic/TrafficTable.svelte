<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Interfaces with live rates and totals since boot: table on desktop, cards on mobile.
  import { formatBytes } from '../../lib/net';
  import { fmtRate, type TrafficRow } from '../../lib/trafficMonitorView';

  interface Props {
    rows: TrafficRow[];
    selected: string;
    onSelect: (name: string) => void;
  }
  let { rows, selected, onSelect }: Props = $props();
</script>

<div class="panel" style="margin-top:18px">
  <div class="panel-h">
    <h2>{tr('trafficTable.interfaces', 'Interfaces')} <span class="cnt-pill">{rows.length}</span></h2>
    <span class="sub">{tr('trafficTable.totalsSinceBoot', 'totals since boot')}</span>
  </div>
  <div class="tbl-desktop" style="overflow-x:auto">
    <table class="clients">
      <thead>
        <tr>
          <th>{tr('common.interface', 'Interface')}</th>
          <th><span class="ar down" aria-hidden="true">↓</span> {tr('trafficTable.received', 'Received')}</th>
          <th><span class="ar up" aria-hidden="true">↑</span> {tr('trafficTable.sent', 'Sent')}</th>
          <th>{tr('trafficTable.totalTransferred', 'Total transferred')}</th>
        </tr>
      </thead>
      <tbody>
        {#each rows as r (r.name)}
          {@const rd = fmtRate(r.down)}
          {@const ru = fmtRate(r.up)}
          <tr class:sel={r.name === selected} onclick={() => onSelect(r.name)}>
            <td class="mono"><button class="ifname" aria-pressed={r.name === selected}>{r.name}</button></td>
            <td class="mono">{rd.val} {rd.unit}</td>
            <td class="mono">{ru.val} {ru.unit}</td>
            <td class="mono">{formatBytes(r.total)}</td>
          </tr>
        {/each}
        {#if !rows.length}
          <tr><td colspan="4" style="color:var(--muted);padding:22px">{tr('trafficTable.collectingCounters', 'Collecting counters…')}</td></tr>
        {/if}
      </tbody>
    </table>
  </div>
  <div class="mcard-list">
    {#each rows as r (r.name)}
      {@const rd = fmtRate(r.down)}
      {@const ru = fmtRate(r.up)}
      <button
        type="button"
        class="mcard"
        class:sel={r.name === selected}
        onclick={() => onSelect(r.name)}
        style="text-align:left;cursor:pointer;font:inherit"
      >
        <div class="mcard-h">
          <b class="mono">{r.name}</b>
          <span class="chip mono">{formatBytes(r.total)}</span>
        </div>
        <div class="mcard-meta mono">
          <span>
            <span class="ar down" aria-hidden="true">↓</span><span class="sr-only">{tr('trafficTable.received', 'Received')}</span>
            {rd.val}
            {rd.unit}
          </span>
          <span>
            <span class="ar up" aria-hidden="true">↑</span><span class="sr-only">{tr('trafficTable.sent', 'Sent')}</span>
            {ru.val}
            {ru.unit}
          </span>
        </div>
      </button>
    {/each}
    {#if !rows.length}<div class="mcard-empty">{tr('trafficTable.collectingCounters', 'Collecting counters…')}</div>{/if}
  </div>
</div>

<style>
  .ifname {
    background: none;
    border: 0;
    padding: 0;
    color: inherit;
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
</style>
