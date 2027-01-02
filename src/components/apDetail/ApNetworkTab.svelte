<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail → LAN & WAN tab (Monitored AP): the beacon's own LAN address and WAN settings.
  import { untrack } from 'svelte';
  import { loadLan, saveLan, type LanCfg } from '../../lib/lan';
  import { loadWan, reconnectWan, type WanCfg } from '../../lib/wan';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { apAddressProblem } from '../../lib/apAddress';
  import { renameBeaconSession } from '../../lib/beaconSession';
  import { isIpv4 } from '../../lib/validate';
  import { session } from '../../lib/stores';
  import { UbusError, type UbusClient } from '../../lib/ubus';
  import LoadFailed from '../LoadFailed.svelte';
  import Loading from '../Loading.svelte';

  interface Props {
    client: () => UbusClient;
    /** The address Flux manages this router at. */
    beaconIp: string;
    beaconLabel: string;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
    /** A kept change moved this router to another address. */
    onMoved: (ip: string) => void;
    reloadToken: number;
  }

  let { client, beaconIp, beaconLabel, syncBackAfterMutation, onMoved, reloadToken }: Props = $props();

  let lanCfg = $state<LanCfg | null>(null);
  /** The address read from the router: tells whether Apply moves it. */
  let savedIp = '';
  let wanCfg = $state<WanCfg | null>(null);
  let loadingNet = $state(false);
  let readFailed = $state(false);
  let savingNet = $state(false);

  async function loadNetworkTab() {
    loadingNet = true;
    readFailed = false;
    // 4 = no such section: an access point without a WAN interface has nothing to show, which is not a failure.
    const failed = (e: unknown) => {
      if (!(e instanceof UbusError && e.code === 4)) readFailed = true;
      return null;
    };
    try {
      const c = client();
      const [l, w] = await Promise.all([loadLan(c).catch(failed), loadWan(c).catch(failed)]);
      lanCfg = l;
      savedIp = l?.ipaddr.trim() ?? '';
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
    const next = lanCfg.ipaddr.trim();
    // A router Flux reaches at another address (its WAN side) keeps that one: nothing to follow then.
    const from = beaconIp;
    const moves = next !== savedIp && savedIp === from;
    savingNet = true;
    try {
      const c = client();
      const bad = moves ? await apAddressProblem(from, next, c) : '';
      if (bad) {
        toast(bad, 'error');
        return;
      }
      await saveLan(lanCfg, c);
      if (moves) c.followTo?.(next);
      startRollbackConfirm(`LAN IP update on ${beaconLabel}`, {
        client: c,
        onKeep: () => {
          if (moves) {
            renameBeaconSession(from, next);
            onMoved(next);
          }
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
  <Loading at="ap-network" />
{:else}
  {#if readFailed}
    <LoadFailed
      message={tr('apNetworkTab.couldNotReadNetwork', 'Could not read all network settings of {beaconLabel}.', { beaconLabel })}
      onRetry={() => void loadNetworkTab()}
    />
  {/if}
  {#if lanCfg}
    <h3 class="u-m-0-0-8 u-fs-14">{tr('apNetworkTab.lanAddressDhcp', 'LAN Address & DHCP')}</h3>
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
    <div class="u-flex u-justify-flex-end u-m-10-0-16">
      <button class="btn primary" type="button" disabled={savingNet || $session.readOnly} onclick={saveBeaconLan}>
        {savingNet ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}
      </button>
    </div>
  {/if}
  {#if wanCfg}
    <div class="form-row u-border-0">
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
