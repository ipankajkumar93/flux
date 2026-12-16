<script lang="ts">
  import { tr } from '../../lib/i18n';
  // LAN → Interfaces: netifd interfaces with Start / Stop / Restart (table on desktop, cards on mobile).
  import { session } from '../../lib/stores';
  import { formatUptime } from '../../lib/net';
  import type { NetInterfaceStatus } from '../../lib/lan';

  interface Props {
    ifaces: NetInterfaceStatus[];
    busy: boolean;
    onAction: (name: string, action: 'up' | 'down' | 'restart') => void;
  }

  let { ifaces, busy, onAction }: Props = $props();

  const stateCls = (i: NetInterfaceStatus) => (i.up ? 'st-ok' : i.pending ? 'st-paused' : 'st-sched');
  const stateText = (i: NetInterfaceStatus) => (i.up ? 'Up' : i.pending ? 'Connecting' : 'Down');
  const protoText = (i: NetInterfaceStatus) => `${i.proto}${i.device ? ` · ${i.device}` : ''}`;
</script>

{#snippet actions(iface: NetInterfaceStatus)}
  {#if iface.up}
    <button class="btn sm" onclick={() => onAction(iface.name, 'restart')} disabled={busy}>{tr('lanIfacesTab.restart', 'Restart')}</button>
    <button class="btn sm ghost" onclick={() => onAction(iface.name, 'down')} disabled={busy}>{tr('lanIfacesTab.stop', 'Stop')}</button>
  {:else}
    <button class="btn sm primary" onclick={() => onAction(iface.name, 'up')} disabled={busy}>{tr('lanIfacesTab.start', 'Start')}</button>
  {/if}
{/snippet}

<div class="panel">
  <div class="panel-h">
    <h2>{tr('lanIfacesTab.networkInterfaces', 'Network Interfaces')}</h2>
    <span class="statechip {ifaces.some((i) => i.up) ? 'st-ok' : 'st-sched'}">
      {tr('lanIfacesTab.up2', '{count} / {count2} up', { count: ifaces.filter((i) => i.up).length, count2: ifaces.length })}
    </span>
  </div>
  <div class="tbl-desktop" style="overflow-x:auto">
    <table class="clients">
      <thead>
        <tr>
          <th>{tr('common.interface', 'Interface')}</th><th>{tr('lanIfacesTab.protocolDevice', 'Protocol / Device')}</th><th>{tr('lanIfacesTab.addresses', 'Addresses')}</th><th>{tr('common.uptime', 'Uptime')}</th><th style="text-align:right">
            {tr('common.actions', 'Actions')}
          </th>
        </tr>
      </thead>
      <tbody>
        {#each ifaces as iface (iface.name)}
          <tr style="cursor:default">
            <td>
              <b>{iface.name}</b>
              <div><span class="statechip {stateCls(iface)}">{stateText(iface)}</span></div>
            </td>
            <td class="mono">{protoText(iface)}</td>
            <td class="mono">
              {#if iface.ipv4.length || iface.ipv6.length}
                {#each iface.ipv4 as a, i (i)}<div>{a}</div>{/each}
                {#each iface.ipv6 as a, i (i)}<div class="hint">{a}</div>{/each}
              {:else}
                <span class="hint">—</span>
              {/if}
            </td>
            <td class="mono hint">{iface.up ? formatUptime(iface.uptimeSec) : '—'}</td>
            <td style="text-align:right;white-space:nowrap">
              {#if !$session.readOnly}{@render actions(iface)}{/if}
            </td>
          </tr>
        {/each}
        {#if !ifaces.length}
          <tr>
            <td colspan="5" style="color:var(--muted);padding:22px">
              {tr('lanIfacesTab.noLogicalNetworkInterfacesReported', 'No logical network interfaces reported by netifd.')}
            </td>
          </tr>
        {/if}
      </tbody>
    </table>
  </div>
  <div class="mcard-list">
    {#each ifaces as iface (iface.name)}
      <div class="mcard">
        <div class="mcard-h">
          <div>
            <b>{iface.name}</b>
            <div class="hint mono">{protoText(iface)}</div>
          </div>
          <span class="statechip {stateCls(iface)}">{stateText(iface)}</span>
        </div>
        <div class="mcard-meta mono">
          {#if iface.ipv4.length || iface.ipv6.length}
            {#each iface.ipv4 as a, i (i)}<span>{a}</span>{/each}
            {#each iface.ipv6 as a, i (i)}<span class="hint">{a}</span>{/each}
          {:else}
            <span>{tr('lanIfacesTab.noIpAssigned', 'No IP assigned')}</span>
          {/if}
          {#if iface.up}<span>{tr('lanIfacesTab.up', 'Up {v}', { v: formatUptime(iface.uptimeSec) })}</span>{/if}
        </div>
        {#if !$session.readOnly}
          <div class="mcard-actions">{@render actions(iface)}</div>
        {/if}
      </div>
    {/each}
    {#if !ifaces.length}
      <div class="mcard-empty">{tr('lanIfacesTab.noLogicalNetworkInterfacesReported', 'No logical network interfaces reported by netifd.')}</div>
    {/if}
  </div>
</div>
