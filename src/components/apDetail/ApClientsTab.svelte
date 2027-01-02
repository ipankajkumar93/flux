<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail → Clients tab: devices on this access point, with Kick / Wake.
  import { untrack } from 'svelte';
  import PrivateNumbers from '../PrivateNumbers.svelte';
  import Icon from '../Icon.svelte';
  import Loading from '../Loading.svelte';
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

<div class="u-flex u-items-center u-justify-space-between u-gap-10 u-mb-12 u-flex-wrap">
  <h3 class="u-m-0 u-fs-14-5 u-inline-flex u-items-center u-gap-8">
    {tr('apClientsTab.connectedClients', 'Connected Clients')}
    <span class="cnt-pill"><PrivateNumbers text={clients.length} /></span>
  </h3>
  <button class="btn sm" type="button" disabled={loadingClients} onclick={loadClientsList}>
    <span class="spin-ic" class:spinning={loadingClients}><Icon name="i-refresh" size={14} /></span> {tr('common.refresh', 'Refresh')}
  </button>
</div>
{#if loadingClients}
  <Loading at="ap-clients" />
{:else if !clients.length}
  <p class="hint">{tr('apClientsTab.noDevicesAreConnectedTo', 'No devices are connected to this router right now.')}</p>
{:else}
  <div class="u-ox-auto">
    <table class="clients">
      <thead>
        <tr><th>{tr('common.device', 'Device')}</th><th>{tr('apClientsTab.ipMac', 'IP / MAC')}</th><th>{tr('common.connection', 'Connection')}</th><th class="u-text-right">{tr('common.actions', 'Actions')}</th></tr>
      </thead>
      <tbody>
        {#each clients as c (c.mac)}
          <tr>
            <td><b>{c.name || c.mac}</b></td>
            <td class="mono u-fs-12">{c.ip || '—'} · {c.mac}</td>
            <td>{bandName[c.band] ?? bandName['?']}{c.signalDbm ? ` (${c.signalDbm} dBm)` : ''}</td>
            <td class="u-text-right">
              <div class="u-inline-flex u-gap-6">
                <!-- Same Kick/Wake buttons as the Devices page and device drawer. -->
                {#if c.ifname}
                  <button
                    class="btn sm kick"
                    type="button"
                    disabled={$session.readOnly}
                    onclick={() => doKick(c)}
                    title={tr('common.disconnectFromWiFi', 'Disconnect from Wi-Fi')}
                  >
                    <Icon name="i-wifi-off" size={14} /> {tr('common.kick', 'Kick')}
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
