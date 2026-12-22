<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail → LAN & WAN tab (Monitored AP): the beacon's own LAN address and WAN settings.
  import { untrack } from 'svelte';
  import { loadLan, saveLan, type LanCfg } from '../../lib/lan';
  import { loadWan, reconnectWan, type WanCfg } from '../../lib/wan';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { isIpv4 } from '../../lib/validate';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
    reloadToken: number;
  }

  let { client, beaconLabel, syncBackAfterMutation, reloadToken }: Props = $props();

  let lanCfg = $state<LanCfg | null>(null);
  let wanCfg = $state<WanCfg | null>(null);
  let loadingNet = $state(false);
  let savingNet = $state(false);

  async function loadNetworkTab() {
    loadingNet = true;
    try {
      const c = client();
      const [l, w] = await Promise.all([loadLan(c).catch(() => null), loadWan(c).catch(() => null)]);
      lanCfg = l;
      wanCfg = w;
    } finally {
      loadingNet = false;
    }
  }

  async function saveBeaconLan() {
    if (!lanCfg || $session.readOnly || savingNet) return;
    if (!isIpv4(lanCfg.ipaddr)) {
      toast(tr('apNetworkTab.enterAValidIpv4Address', 'Enter a valid IPv4 address'), 'error');
      return;
    }
    savingNet = true;
    try {
      await saveLan(lanCfg, client());
      startRollbackConfirm(`LAN IP update on ${beaconLabel}`, {
        client: client(),
        onKeep: () => {
          void syncBackAfterMutation(true);
        },
        onRevert: () => {
          void syncBackAfterMutation(true);
        }
      });
    } catch (e) {
      toast(errorText(e, tr('apNetworkTab.couldNotSaveBeaconLan', 'Could not save beacon LAN settings')), 'error');
    } finally {
      savingNet = false;
    }
  }

  // Loads when the tab opens, and again whenever the page bumps reloadToken.
  $effect(() => {
    void reloadToken;
    untrack(() => void loadNetworkTab());
  });
</script>

{#if loadingNet}
  <div class="skel" style="height:100px"></div>
{:else}
  {#if lanCfg}
    <h3 style="margin:0 0 8px;font-size:14px">{tr('apNetworkTab.lanAddressDhcp', 'LAN Address & DHCP')}</h3>
    <div class="form-row">
      <label class="lbl" for="ap-lan-ip">{tr('common.routerAddress', 'Router address')}</label>
      <div class="ctl">
        <input id="ap-lan-ip" type="text" class="mono" bind:value={lanCfg.ipaddr} disabled={$session.readOnly} />
      </div>
    </div>
    <div class="form-row">
      <label class="lbl" for="ap-lan-mask">{tr('common.subnetMask', 'Subnet mask')}</label>
      <div class="ctl">
        <input id="ap-lan-mask" type="text" class="mono" bind:value={lanCfg.netmask} disabled={$session.readOnly} />
      </div>
    </div>
    <div style="display:flex;justify-content:flex-end;margin:10px 0 16px">
      <button class="btn primary" type="button" disabled={savingNet || $session.readOnly} onclick={saveBeaconLan}>
        {savingNet ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}
      </button>
    </div>
  {/if}
  {#if wanCfg}
    <div class="form-row" style="border:0">
      <div class="lbl">{tr('apNetworkTab.connectionType', 'Connection type')}<small class="mono">{wanCfg.proto}</small></div>
      <div class="ctl">
        <button
          class="btn sm"
          type="button"
          disabled={$session.readOnly}
          onclick={() => {
            void reconnectWan(undefined, client()).then(() => toast('Reconnected WAN', 'info'));
          }}
        >
          {tr('apNetworkTab.reconnectWan', 'Reconnect WAN')}
        </button>
      </div>
    </div>
  {/if}
{/if}
