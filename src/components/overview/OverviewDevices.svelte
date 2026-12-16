<script lang="ts">
  // Overview: Connected Devices table with search; a row opens the device drawer.
  import Icon from '../Icon.svelte';
  import { bandClass, bandName, formatPortSpeed } from '../../lib/net';
  import type { Client } from '../../lib/clients';
  import type { LimitMaps } from '../../lib/fleetControls';
  import { deviceBadges, filterClients, signalBars, type ApInfo } from '../../lib/overview';
  import { inspectedDeviceMac } from '../../lib/stores';

  interface Props {
    clients: Client[];
    limits: LimitMaps;
    gatewayApLabel: string;
    gatewayIp: string;
    apInfoFor: (mac: string) => ApInfo | null;
    apRoleCls: (ip: string) => string;
  }

  let { clients, limits, gatewayApLabel, gatewayIp, apInfoFor, apRoleCls }: Props = $props();

  let query = $state('');
  const filtered = $derived(filterClients(clients, query, (mac) => apInfoFor(mac)?.apName || gatewayApLabel));
</script>

<div class="panel" style="margin-top:18px">
  <div class="panel-h">
    <h2>
      Connected Devices <span class="cnt-pill">
        {filtered.length}{#if filtered.length !== clients.length}
          / {clients.length}{/if}
      </span>
    </h2>
    <input
      class="tsearch"
      type="search"
      placeholder="Search name, IP, or MAC…"
      bind:value={query}
      aria-label="Search connected devices"
    />
  </div>
  <div style="overflow-x:auto">
    <table class="clients">
      <thead><tr><th>Device</th><th>AP / Node</th><th>IP Address</th><th>Connection</th><th>Signal</th></tr></thead>
      <tbody>
        {#each filtered as c (c.id)}
          {@const macKey = c.mac.toUpperCase()}
          {@const ap = apInfoFor(c.mac)}
          {@const badges = deviceBadges(limits, c.mac)}
          <tr class:sel={$inspectedDeviceMac?.toUpperCase() === macKey} onclick={() => inspectedDeviceMac.set(c.mac)}>
            <td>
              <div class="cname">
                <span class="mi"><Icon name={c.kind} size={17} /></span>
                <span>
                  <b>{c.name}</b>
                  <small class="mono">
                    {c.mac}{#if c.signalDbm != null}
                      · {c.signalDbm} dBm{/if}
                  </small>
                  {#if badges.length}
                    <div class="dev-flags">
                      {#each badges as b (b.text)}
                        <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
                      {/each}
                    </div>
                  {/if}
                </span>
              </div>
            </td>
            <td>
              <span class={apRoleCls(ap?.apIp || gatewayIp || 'gateway')}>{ap?.apName || gatewayApLabel}</span>
              {#if ap && ap.vlanId !== '—'}
                <span class="statechip st-sched" style="margin-left:4px">VLAN {ap.vlanId}</span>
              {/if}
              {#if ap?.portLabel}
                <div class="hint mono" style="font-size:11.5px;margin-top:3px">
                  {ap.portLabel}{ap.linkSpeedMbps ? ` · ${formatPortSpeed(ap.linkSpeedMbps)}` : ''}
                </div>
              {/if}
            </td>
            <td class="mono">{c.ip}</td>
            <td><span class="bandchip {bandClass[c.band]}">{bandName[c.band]}</span></td>
            <td>
              <span class="sig">
                {#each signalBars(c.signal) as on, bi (bi)}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}
              </span>
            </td>
          </tr>
        {/each}
        {#if !clients.length}
          <tr><td colspan="5" style="color:var(--muted);padding:22px">No connected devices seen yet.</td></tr>
        {:else if !filtered.length}
          <tr><td colspan="5" style="color:var(--muted);padding:22px">No devices match “{query}”.</td></tr>
        {/if}
      </tbody>
    </table>
  </div>
</div>
