<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail: switch between Adopted AP and Monitored AP (confirm dialog, Wired AP conversion with rollback).
  import { DEFAULT_NETMASK, OPENWRT_LAN_IP } from '../../lib/defaults';
  import Modal from '../Modal.svelte';
  import Loading from '../Loading.svelte';
  import { applyWiredAp, finalizeApServices, loadApState, savePreAdoptBackup, type ApState } from '../../lib/apMode';
  import { LEAVE_NETWORK } from '../../lib/leaveNetwork';
  import { configureBeaconTimeAndCountry } from '../../lib/timeSync';
  import { readGatewayMainWifiProfile, type ManagedBeacon } from '../../lib/meshSync';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { MeshActionReply, callChecked } from '../../lib/schemas';
  import { isIpv4 } from '../../lib/validate';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';

  interface Props {
    client: () => UbusClient;
    beacon: ManagedBeacon;
    beaconLabel: string;
    isMonitored: boolean;
    gatewayIp: string;
    syncBackAfterMutation: (reloadCurrent?: boolean) => Promise<void>;
    onAdopted: () => void;
  }

  let {
    client,
    beacon = $bindable(),
    beaconLabel,
    isMonitored,
    gatewayIp,
    syncBackAfterMutation,
    onAdopted
  }: Props = $props();

  let modeModal = $state(false);
  let switchingMode = $state(false);
  let modeRestoreSnapshot = $state(false);
  let modeLoading = $state(false);
  let modeApState = $state<ApState | null>(null);
  let modeIncludeWanPort = $state(true);
  let modeDisableServices = $state(true);
  let modeApIp = $state('');

  let modeApMask = DEFAULT_NETMASK;

  let modeApGw = $state('');

  let modeApDns = '';

  export async function openModeModal() {
    modeRestoreSnapshot = false;
    modeApState = null;
    modeModal = true;
    if (isMonitored) {
      modeLoading = true;
      try {
        const st = await loadApState(client()).catch(() => null);
        modeApState = st;
        modeApIp = st?.lanIp || beacon.ip;
        modeApMask = st?.lanNetmask || DEFAULT_NETMASK;
        modeApGw = gatewayIp || st?.lanGateway || '';
        modeApDns = gatewayIp || st?.lanDns || '';
        modeIncludeWanPort = st ? (st.canBridgeWanPort && !st.wanInLanBridge ? true : st.wanInLanBridge) : true;
        modeDisableServices = true;
      } finally {
        modeLoading = false;
      }
    }
  }

  async function doToggleBeaconMode() {
    if ($session.readOnly || switchingMode) return;
    switchingMode = true;
    try {
      const c = client();
      const nextMode = isMonitored ? 'adopt' : 'monitor';
      if (nextMode === 'monitor') {
        const res = await callChecked(
          MeshActionReply,
          'flux.mesh',
          'set_mode',
          {
            mode: 'monitor',
            restore_snapshot: modeRestoreSnapshot
          },
          {},
          c
        );
        if (res.ok === false || res.ok === 0) {
          throw new Error(res.message || 'Could not switch to Monitored AP.');
        }
        beacon = { ...beacon, mode: 'monitor', profile_rev: '' };
        modeModal = false;
        await syncBackAfterMutation(true);
        toast(
          !modeRestoreSnapshot
            ? `Switched ${beaconLabel} to Monitored AP.`
            : res.restored === false
              ? LEAVE_NETWORK.notRestored(`Switched ${beaconLabel} to Monitored AP.`, res.note || '')
              : `Switched ${beaconLabel} to Monitored AP and restored pre-Adopt settings. ${LEAVE_NETWORK.checking()}`,
          modeRestoreSnapshot && res.restored === false ? 'info' : 'success'
        );
      } else {
        if (modeApIp.trim() && !isIpv4(modeApIp.trim())) {
          throw new Error(tr('apModeSwitch.enterAValidRouterAddress', 'Enter a valid router address.'));
        }
        const gw = await readGatewayMainWifiProfile();
        // Back up the current (pre-Adopt) settings first: set_mode adopt saves one only after the
        // network below was converted, which is too late to undo the WAN-port bridge later.
        await savePreAdoptBackup(c);
        const resolvedGwIp = modeApGw.trim() || gatewayIp || OPENWRT_LAN_IP;
        const resolvedDnsIp = modeApDns.trim() || resolvedGwIp;
        const payload = {
          mesh_id: gw.meshId || 'flux',
          country: gw.country,
          profile_rev: gw.profileRev,
          ssids: gw.ssids,
          nets: gw.nets,
          // U-MESH-EMPTY: a Gateway with no main network: the AP mirrors it (removes its main Wi-Fi).
          ...(gw.noNetworks ? { no_networks: true } : {})
        };

        const finishAdoptAfterNetworkReady = async () => {
          await finalizeApServices(modeDisableServices, c);
          const res = await callChecked(MeshActionReply, 'flux.mesh', 'set_mode', { mode: 'adopt', payload }, {}, c);
          if (res.ok === false || res.ok === 0) {
            throw new Error(res.message || 'Could not upgrade to Adopted AP.');
          }
          await configureBeaconTimeAndCountry(
            {
              gatewayIp: resolvedGwIp,
              country: gw.country,
              applyTimezone: false,
              applyCountry: true
            },
            c
          ).catch(() => {});
          beacon = { ...beacon, mode: 'adopt', profile_rev: res?.profile_rev || gw.profileRev };
          onAdopted();
          await syncBackAfterMutation(true);
          toast(tr('apModeSwitch.upgradedToAdoptedApAnd', 'Upgraded {beaconLabel} to Adopted AP and synced Gateway Wi-Fi.', { beaconLabel }), 'success');
        };

        if (modeApState && modeApState.currentMode !== 'wired_ap') {
          await applyWiredAp(
            {
              state: modeApState,
              lanProto: 'static',
              lanIp: modeApIp.trim() || beacon.ip,
              lanNetmask: modeApMask.trim() || DEFAULT_NETMASK,
              lanGateway: resolvedGwIp,
              lanDns: resolvedDnsIp,
              includeWanPort: modeIncludeWanPort,
              disableServices: modeDisableServices,
              syncWifi: false,
              wifiSsid: '',
              wifiEncryption: 'sae-mixed',
              wifiKey: '',
              fastRoaming: true
            },
            c
          );
          modeModal = false;
          startRollbackConfirm(`Upgrade ${beaconLabel} to Adopted AP`, {
            client: c,
            timeout: 90,
            onKeep: () => {
              void finishAdoptAfterNetworkReady().catch((err: unknown) =>
                toast(errorText(err, tr('apModeSwitch.couldNotFinishAdoptedAp', 'Could not finish Adopted AP setup')), 'error')
              );
            },
            onRevert: () => {
              toast(tr('apModeSwitch.upgradeCancelledRouterNetworkSettings', 'Upgrade cancelled — router network settings reverted.'), 'info');
              void syncBackAfterMutation(true);
            }
          });
        } else {
          await finishAdoptAfterNetworkReady();
          modeModal = false;
        }
      }
    } catch (e) {
      toast(errorText(e, tr('apModeSwitch.couldNotChangeBeaconMode', 'Could not change beacon mode')), 'error');
    } finally {
      switchingMode = false;
    }
  }
</script>

<Modal
  open={modeModal}
  title={isMonitored ? tr('apModeSwitch.upgradeToAdoptedAp', 'Upgrade to Adopted AP?') : tr('apModeSwitch.switchToMonitoredAp2', 'Switch to Monitored AP?')}
  message={isMonitored
    ? `Configure ${beaconLabel} as a Wired Access Point (DHCP off, firewall off) and push all Gateway Main LAN Wi-Fi SSIDs, security, country, and 802.11r roaming.`
    : `${beaconLabel} will stop following Gateway Wi-Fi syncs and return to independent Wi-Fi management.`}
  confirmLabel={switchingMode ? tr('apModeSwitch.switching', 'Switching…') : isMonitored ? tr('apModeSwitch.adoptSyncWiFi', 'Adopt & Sync Wi-Fi') : tr('apModeSwitch.switchToMonitoredAp', 'Switch to Monitored AP')}
  confirmDisabled={modeLoading}
  busy={switchingMode}
  onConfirm={doToggleBeaconMode}
  onCancel={() => (modeModal = false)}
>
  {#if !isMonitored}
    <label class="followlbl u-mb-6">
      <input type="checkbox" bind:checked={modeRestoreSnapshot} />
      <span>{LEAVE_NETWORK.restoreLabel}</span>
    </label>
    <p class="hint u-m-0-0-12">{LEAVE_NETWORK.restoreHint}</p>
  {:else if modeLoading}
    <Loading at="mode-switch" inline />
  {:else if modeApState && modeApState.currentMode !== 'wired_ap'}
    <div class="u-grid u-gap-10 u-mb-12">
      <div class="form-row u-p-6-0">
        <label class="lbl" for="mode-ap-ip">{tr('common.routerAddress', 'Router address')}</label>
        <div class="ctl"><input id="mode-ap-ip" type="text" class="mono" bind:value={modeApIp} /></div>
      </div>
      <div class="form-row u-p-6-0">
        <label class="lbl" for="mode-ap-gw">{tr('apModeSwitch.gatewayAddressDns', 'Gateway address & DNS')}</label>
        <div class="ctl"><input id="mode-ap-gw" type="text" class="mono" bind:value={modeApGw} /></div>
      </div>
      {#if modeApState.canBridgeWanPort}
        <label class="followlbl">
          <input type="checkbox" bind:checked={modeIncludeWanPort} /> {tr('apModeSwitch.bridgeWanPortIntoLan', 'Bridge WAN port into LAN (makes every Ethernet port usable)')}
        </label>
      {/if}
      <label class="followlbl">
        <input type="checkbox" bind:checked={modeDisableServices} /> {tr('apModeSwitch.disableRouterDhcpServerFirewall', 'Disable router DHCP server & firewall (standard Wired AP mode)')}
      </label>
    </div>
  {/if}
</Modal>
