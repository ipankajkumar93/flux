<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail → Clients tab: devices on this access point, with Kick / Wake.
  import { untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import { bandName, type Client } from '../../lib/net';
  import { fetchIsolatedBeaconClients } from '../../lib/fleet';
  import { kickClient, wake } from '../../lib/devices';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';

  interface Props {
    client: () => UbusClient;
    gatewayIp: string;
    reloadToken: number;
  }

  let { client, gatewayIp, reloadToken }: Props = $props();

  let clients = $state<Client[]>([]);
  let loadingClients = $state(false);

  async function loadClientsList() {
    loadingClients = true;
    try {
      clients = await fetchIsolatedBeaconClients(client(), {
        gatewayIp,
        excludeIps: gatewayIp ? [gatewayIp] : []
      });
    } catch (e) {
      toast(errorText(e, tr('apClientsTab.couldNotLoadBeaconClients', 'Could not load beacon clients')), 'error');
    } finally {
      loadingClients = false;
    }
  }

  async function doKick(c: Client) {
    if (!c.ifname || $session.readOnly) return;
    try {
      await kickClient(c.ifname, c.mac, client());
      toast(tr('apClientsTab.disconnected', 'Disconnected {mac}', { mac: c.name || c.mac }), 'info');
      await loadClientsList();
    } catch (e) {
      toast(errorText(e, tr('apClientsTab.couldNotKickClient', 'Could not kick client')), 'error');
    }
  }

  async function doWake(c: Client) {
    try {
      await wake(c.mac, 'br-lan', client());
      toast(tr('apClientsTab.sentWakeOnLanPacket', 'Sent Wake-on-LAN packet to {mac}', { mac: c.name || c.mac }), 'success');
    } catch (e) {
      toast(errorText(e, tr('apClientsTab.wakeOnLanFailed', 'Wake-on-LAN failed')), 'error');
    }
  }

  // Loads when the tab opens, and again whenever the page bumps reloadToken.
  $effect(() => {
    void reloadToken;
    untrack(() => void loadClientsList());
  });
</script>

<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;flex-wrap:wrap">
  <h3 style="margin:0;font-size:14.5px;display:inline-flex;align-items:center;gap:8px">
    {tr('apClientsTab.connectedClients', 'Connected Clients')}
    <span class="cnt-pill">{clients.length}</span>
  </h3>
  <button class="btn sm" type="button" disabled={loadingClients} onclick={loadClientsList}>
    <span class="spin-ic" class:spinning={loadingClients}><Icon name="i-refresh" size={14} /></span> {tr('common.refresh', 'Refresh')}
  </button>
</div>
{#if loadingClients}
  <div class="skel" style="height:100px"></div>
{:else if !clients.length}
  <p class="hint">{tr('apClientsTab.noDevicesAreConnectedTo', 'No devices are connected to this router right now.')}</p>
{:else}
  <div style="overflow-x:auto">
    <table class="clients">
      <thead>
        <tr><th>{tr('common.device', 'Device')}</th><th>{tr('apClientsTab.ipMac', 'IP / MAC')}</th><th>{tr('common.connection', 'Connection')}</th><th style="text-align:right">{tr('common.actions', 'Actions')}</th></tr>
      </thead>
      <tbody>
        {#each clients as c (c.mac)}
          <tr>
            <td><b>{c.name || c.mac}</b></td>
            <td class="mono" style="font-size:12px">{c.ip || '—'} · {c.mac}</td>
            <td>{bandName[c.band] ?? bandName['?']}{c.signalDbm ? ` (${c.signalDbm} dBm)` : ''}</td>
            <td style="text-align:right">
              <div style="display:inline-flex;gap:6px">
                <!-- Same Kick/Wake buttons as the Devices page and device drawer. -->
                {#if c.ifname}
                  <button
                    class="btn sm danger"
                    type="button"
                    disabled={$session.readOnly}
                    onclick={() => doKick(c)}
                    title={tr('common.disconnectFromWiFi', 'Disconnect from Wi-Fi')}
                  >
                    <Icon name="i-wifi" size={14} /> {tr('common.kick', 'Kick')}
                  </button>
                {/if}
                <button
                  class="btn sm wake"
                  type="button"
                  disabled={$session.readOnly}
                  onclick={() => doWake(c)}
                  title={tr('common.wakeOnLan', 'Wake-on-LAN')}
                >
                  <Icon name="i-power" size={14} /> {tr('common.wake', 'Wake')}
                </button>
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
