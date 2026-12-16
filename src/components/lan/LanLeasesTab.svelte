<script lang="ts">
  // LAN → Active Leases: search and "Make static" (table on desktop, cards on mobile).
  import { session } from '../../lib/stores';
  import type { ActiveLease } from '../../lib/lan';
  import { filterLeases, leaseExpiresText } from '../../lib/lanView';

  interface Props {
    leases: ActiveLease[];
    busy: boolean;
    /** Kept by the page so the search survives switching tabs. */
    query: string;
    onMakeStatic: (l: ActiveLease) => void;
  }

  let { leases, busy, query = $bindable(), onMakeStatic }: Props = $props();

  const filtered = $derived(filterLeases(leases, query));
  const emptyText = $derived(query.trim() ? 'No matching DHCP leases.' : 'No active DHCP leases.');
</script>

<div class="panel">
  <div class="panel-h">
    <h2>Active DHCP Leases</h2>
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <span class="statechip st-ok">{leases.length} active</span>
      {#if leases.length > 0}
        <input
          class="tsearch"
          type="search"
          placeholder="Search host, IP or MAC…"
          bind:value={query}
          aria-label="Search DHCP leases"
        />
      {/if}
    </div>
  </div>
  <div class="tbl-desktop" style="overflow-x:auto">
    <table class="clients">
      <thead>
        <tr>
          <th>Hostname</th><th>IP Address</th><th>MAC</th><th>Expires</th><th style="text-align:right">Action</th>
        </tr>
      </thead>
      <tbody>
        {#each filtered as l, i (i)}
          <tr style="cursor:default">
            <td><b>{l.hostname || '(unnamed)'}</b></td>
            <td class="mono">{l.ip}</td>
            <td class="mono hint">{l.mac}</td>
            <td class="mono hint">{leaseExpiresText(l.expiresSec)}</td>
            <td style="text-align:right">
              {#if !$session.readOnly}
                <button class="btn sm" onclick={() => onMakeStatic(l)} disabled={busy}>Make static</button>
              {/if}
            </td>
          </tr>
        {/each}
        {#if !filtered.length}<tr><td colspan="5" style="color:var(--muted);padding:22px">{emptyText}</td></tr>{/if}
      </tbody>
    </table>
  </div>
  <div class="mcard-list">
    {#each filtered as l, i (i)}
      <div class="mcard">
        <div class="mcard-h">
          <b>{l.hostname || '(unnamed)'}</b>
          <span class="chip mono">{l.ip}</span>
        </div>
        <div class="mcard-meta mono">
          <span>{l.mac}</span>
          <span>Expires: {leaseExpiresText(l.expiresSec)}</span>
        </div>
        {#if !$session.readOnly}
          <div class="mcard-actions">
            <button class="btn sm" onclick={() => onMakeStatic(l)} disabled={busy}>Make static</button>
          </div>
        {/if}
      </div>
    {/each}
    {#if !filtered.length}<div class="mcard-empty">{emptyText}</div>{/if}
  </div>
</div>
