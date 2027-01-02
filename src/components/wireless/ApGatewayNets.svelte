<script lang="ts">
  // Adopted AP, Guest and IoT pages: the Gateway's network as this access point broadcasts it. Nothing can be changed here.
  import { onMount } from 'svelte';
  import { errorText } from '../../lib/errors';
  import { tr } from '../../lib/i18n';
  import { apNetState, ownNetText, type ApNetState, type ShareId } from '../../lib/netShare';
  import { MeshStatus, callChecked } from '../../lib/schemas';
  import { ownedNetworks, type OwnedNetwork } from '../../lib/wifiOwner';
  import { ENC_OPTIONS, loadWireless } from '../../lib/wireless';
  import Icon from '../Icon.svelte';
  import WifiQrModal from './WifiQrModal.svelte';
  import Loading from '../Loading.svelte';

  let { id }: { id: ShareId } = $props();

  let nets = $state<OwnedNetwork[]>([]);
  let said = $state<ApNetState>('unknown');
  let loading = $state(true);
  let error = $state('');
  let qr = $state<OwnedNetwork | null>(null);

  const air = $derived(ownNetText(said));
  const title = $derived(id === 'guest' ? tr('common.guestWiFi', 'Guest Wi-Fi') : tr('common.iotWiFi', 'IoT Wi-Fi'));

  async function load() {
    loading = true;
    error = '';
    try {
      const [radios, mesh] = await Promise.all([
        loadWireless(),
        callChecked(MeshStatus, 'flux.mesh', 'status', {}).catch(() => null)
      ]);
      nets = ownedNetworks(radios, id);
      said = mesh ? apNetState(mesh.nets, id) : 'unknown';
    } catch (e) {
      error = errorText(e, tr('wireless.couldNotReadTheWireless', 'Could not read the wireless configuration.'));
    } finally {
      loading = false;
    }
  }
  onMount(load);
</script>

<div class="panel u-max-w-720 gw-nets">
  <div class="panel-h">
    <h2>{title} <span class="cnt-pill">{nets.length}</span></h2>
    <button class="btn sm u-ml-auto" type="button" onclick={load} disabled={loading}>
      <span class="spin-ic" class:spinning={loading}><Icon name="i-refresh" size={14} /></span>
      {tr('common.refresh', 'Refresh')}
    </button>
  </div>
  <div class="panel-b">
    {#if loading && !nets.length}
      <Loading at={`gateway-nets-${id}`} inline />
    {:else if error}
      <p class="u-c-crit-text u-m-0" role="alert">{error}</p>
    {:else if !nets.length}
      <p class="hint u-m-0">
        {tr('apGatewayNets.none', 'The Gateway sends no such network to this access point.')}
      </p>
    {:else}
      {#each nets as n (`${n.ssid}:${n.encryption}:${n.bands[0]?.label}`)}
        <div class="net">
          <div class="who">
            <div class="name">
              <b>{n.ssid}</b>
              {#if said === 'ok' && n.bands.every((b) => b.off)}
                <span class="statechip st-off">{tr('common.off', 'Off')}</span>
              {:else}
                <span class="statechip {air.tone}">{air.chip}</span>
              {/if}
            </div>
            <div class="hint mono">
              {n.bands.map((b) => b.label).join(' + ')} · {ENC_OPTIONS.find((e) => e.v === n.encryption)?.label ??
                n.encryption}
            </div>
          </div>
          <button class="btn sm" type="button" onclick={() => (qr = n)}>
            <Icon name="i-qr" size={14} />
            {tr('common.shareQr', 'Share QR')}
          </button>
        </div>
      {/each}
      {#if air.why}<p class="hint why">{air.why}</p>{/if}
    {/if}
  </div>
</div>

<WifiQrModal open={qr !== null} ssid={qr ?? undefined} onClose={() => (qr = null)} />

<style>
  .gw-nets {
    margin-top: 18px;
  }
  .net {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 0;
    border-bottom: 1px solid var(--line-soft);
  }
  .net:first-child {
    padding-top: 0;
  }
  .net:last-child {
    padding-bottom: 0;
    border-bottom: 0;
  }
  .who {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .name {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 8px;
  }
  .why {
    margin: 12px 0 0;
  }
</style>
