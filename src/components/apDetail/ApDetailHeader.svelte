<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail header: name, mode and link chips, and the Sync Wi-Fi / Reboot / LuCI / Remove actions.
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import { reboot } from '../../lib/system';
  import { type ManagedBeacon } from '../../lib/meshSync';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { invalidateBeaconSession } from '../../lib/beaconSession';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';
  import type { BeaconAuthState } from '../../lib/beaconSession';

  interface Props {
    client: () => UbusClient;
    beacon: ManagedBeacon;
    beaconLabel: string;
    isMonitored: boolean;
    isOutOfSync: boolean;
    auth: BeaconAuthState;
    syncingWifi: boolean;
    luciHref: string;
    onClose: () => void;
    doSyncWifi: () => void;
    onRemoveBeacon: (() => void) | null;
  }

  let {
    client,
    beacon,
    beaconLabel,
    isMonitored,
    isOutOfSync,
    auth,
    syncingWifi,
    luciHref,
    onClose,
    doSyncWifi,
    onRemoveBeacon
  }: Props = $props();

  let rebootModal = $state(false);
  let rebooting = $state(false);

  async function doRebootBeacon() {
    if ($session.readOnly || rebooting) return;
    rebooting = true;
    try {
      await reboot('Reboot triggered from Gateway Beacons UI', client());
      invalidateBeaconSession(beacon.ip);
      rebootModal = false;
      toast(tr('apDetailHeader.isRebooting60s', '{beaconLabel} is rebooting (~60s).', { beaconLabel }), 'success');
    } catch (e) {
      toast(errorText(e, tr('apDetailHeader.rebootFailed', 'Reboot failed')), 'error');
    } finally {
      rebooting = false;
    }
  }
</script>

<div class="panel-h u-flex-wrap u-gap-12">
  <div class="u-flex u-items-center u-gap-10 u-flex-wrap u-min-w-0">
    <button class="btn sm u-min-w-auto u-h-32 u-p-0-12" type="button" onclick={onClose}>
      ← {tr('apDetailHeader.back', 'Beacons')}
    </button>
    <span class="hcard-ic tone-good u-w-34 u-h-34 u-radius-9" aria-hidden="true">
      <Icon name="d-router" size={17} />
    </span>
    <div class="u-min-w-0">
      <div class="u-flex u-items-center u-gap-8 u-flex-wrap">
        <h2 class="u-m-0 u-fs-16">{beaconLabel}</h2>
        <span class="statechip {isMonitored ? 'st-sched' : 'st-ok'}">
          {isMonitored ? tr('common.monitoredAp', 'Monitored AP') : tr('common.adoptedAp', 'Adopted AP')}
        </span>
        <span class="chip u-m-0">
          {beacon.backhaul === 'wireless'
            ? beacon.signal != null && beacon.signal !== ''
              ? `Wireless (${beacon.signal} dBm)`
              : tr('apDetailHeader.wirelessBackhaul', 'Wireless backhaul')
            : tr('apDetailHeader.wiredBackhaul', 'Wired backhaul')}
        </span>
        {#if isOutOfSync}
          <span class="statechip st-paused">{tr('common.outOfSync', 'Out of sync')}</span>
        {/if}
      </div>
      <div class="mono hint u-fs-12">
        {beacon.ip}{auth.authenticated
          ? ` · signed in (${auth.scheme === 'http' ? 'http — unencrypted' : auth.scheme || 'https'})`
          : ''}
      </div>
    </div>
  </div>
  <div class="u-flex u-gap-8 u-items-center u-flex-wrap u-ml-auto">
    {#if !isMonitored}
      <button
        class="btn sm {isOutOfSync ? 'primary' : ''} u-min-w-auto u-h-32 u-p-0-12"
        type="button"
        disabled={syncingWifi || $session.readOnly || !auth.authenticated}
        title={tr('apDetailHeader.pushGatewayWiFiName', 'Push Gateway Wi-Fi name, password and security settings to this Adopted AP')}
        onclick={doSyncWifi}
      >
        {syncingWifi ? tr('common.syncing', 'Syncing…') : tr('apDetailHeader.syncWiFi', 'Sync Wi-Fi')}
      </button>
    {/if}
    <button
      class="btn sm warn u-min-w-auto u-h-32 u-p-0-12"
      type="button"
      disabled={$session.readOnly || !auth.authenticated}
      onclick={() => (rebootModal = true)}
    >
      <Icon name="i-restart" size={14} />
      {tr('apDetailHeader.reboot', 'Reboot')}
    </button>
    <a
      class="btn sm u-min-w-auto u-h-32 u-p-0-12 u-text-decoration-none u-inline-flex u-items-center u-gap-6"
      href={luciHref}
      target="_blank"
      rel="noopener noreferrer"
    >
      {tr('apDetailHeader.openLuciLink', 'Open LuCI')} <Icon name="i-external" size={13} />
    </a>
    {#if onRemoveBeacon}
      <button
        class="btn sm danger u-min-w-auto u-h-32 u-p-0-12"
        type="button"
        disabled={$session.readOnly}
        onclick={onRemoveBeacon}
      >
        <Icon name="i-trash" size={14} />
        {tr('common.remove', 'Remove')}
      </button>
    {/if}
  </div>
</div>
<Modal
  open={rebootModal}
  title={`Reboot ${beaconLabel}?`}
  message={tr('apDetailHeader.connectedClientsOnThisAccess', 'Connected clients on this access point will drop briefly (~60 seconds) while it restarts.')}
  confirmLabel={rebooting ? tr('apDetailHeader.rebooting', 'Rebooting…') : tr('apDetailHeader.reboot', 'Reboot')}
  danger={true}
  busy={rebooting}
  onConfirm={doRebootBeacon}
  onCancel={() => (rebootModal = false)}
/>
