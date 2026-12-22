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
    backLabel: string;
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
    backLabel,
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

<div class="panel-h" style="flex-wrap:wrap;gap:12px">
  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0">
    <button class="btn sm" type="button" style="min-width:auto;height:32px;padding:0 12px" onclick={onClose}>
      ← {backLabel}
    </button>
    <span class="hcard-ic tone-good" style="width:34px;height:34px;border-radius:9px" aria-hidden="true">
      <Icon name="d-router" size={17} />
    </span>
    <div style="min-width:0">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <h2 style="margin:0;font-size:16px">{beaconLabel}</h2>
        <span class="statechip {isMonitored ? 'st-sched' : 'st-ok'}">
          {isMonitored ? tr('common.monitoredAp', 'Monitored AP') : tr('common.adoptedAp', 'Adopted AP')}
        </span>
        <span class="chip" style="margin:0">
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
      <div class="mono hint" style="font-size:12px">
        {beacon.ip}{auth.authenticated
          ? ` · signed in (${auth.scheme === 'http' ? 'http — unencrypted' : auth.scheme || 'https'})`
          : ''}
      </div>
    </div>
  </div>
  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-left:auto">
    {#if !isMonitored}
      <button
        class="btn sm {isOutOfSync ? 'primary' : ''}"
        type="button"
        style="min-width:auto;height:32px;padding:0 12px"
        disabled={syncingWifi || $session.readOnly || !auth.authenticated}
        title={tr('apDetailHeader.pushGatewayWiFiName', 'Push Gateway Wi-Fi name, password and security settings to this Adopted AP')}
        onclick={doSyncWifi}
      >
        {syncingWifi ? tr('common.syncing', 'Syncing…') : tr('apDetailHeader.syncWiFi', 'Sync Wi-Fi')}
      </button>
    {/if}
    <button
      class="btn sm warn"
      type="button"
      style="min-width:auto;height:32px;padding:0 12px"
      disabled={$session.readOnly || !auth.authenticated}
      onclick={() => (rebootModal = true)}
    >
      {tr('apDetailHeader.reboot', 'Reboot')}
    </button>
    <a
      class="btn sm"
      href={luciHref}
      target="_blank"
      rel="noopener noreferrer"
      style="min-width:auto;height:32px;padding:0 12px;text-decoration:none;display:inline-flex;align-items:center"
    >
      {tr('apDetailHeader.openLuci', 'Open LuCI ↗')}
    </a>
    {#if onRemoveBeacon}
      <button
        class="btn sm danger"
        type="button"
        style="min-width:auto;height:32px;padding:0 12px"
        disabled={$session.readOnly}
        onclick={onRemoveBeacon}
      >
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
