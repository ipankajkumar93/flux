<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacons: remove a beacon (Gateway) or leave the network (Adopted/Monitored AP), with its internet limits.
  import Modal from '../Modal.svelte';
  import { DEFAULT_NETMASK, OPENWRT_LAN_IP } from '../../lib/defaults';
  import { LEAVE_NETWORK } from '../../lib/leaveNetwork';
  import { getBeaconAuthState, getBeaconClient } from '../../lib/beaconSession';
  import { removeBeaconFromNetwork, type ManagedBeacon } from '../../lib/meshSync';
  import {
    limitedDeviceCount,
    loadRouterControls,
    removeRouterLimits,
    type RouterControls
  } from '../../lib/fleetControls';
  import type { ApState } from '../../lib/apMode';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { MeshActionReply, callChecked } from '../../lib/schemas';
  import { managedFromNode, type MeshNode, type MeshStatus } from '../../lib/beaconsView';

  interface Props {
    removeTarget: MeshNode | null;
    managedBeacon: ManagedBeacon | null;
    isAgent: boolean;
    isMonitoredAgent: boolean;
    meshStatus: MeshStatus | null;
    apState: ApState | null;
    meshNodes: MeshNode[];
    load: (forceRefresh?: boolean, silent?: boolean) => Promise<void>;
  }

  let {
    removeTarget = $bindable(),
    managedBeacon = $bindable(),
    isAgent,
    isMonitoredAgent,
    meshStatus,
    apState,
    meshNodes,
    load
  }: Props = $props();

  let removeRestoreSnapshot = $state(true);
  let removingBeacon = $state(false);
  /**
   * Internet limits (parental pause/schedule, block, bandwidth) kept on the router being removed.
   * They stay by default: removing a router must never quietly lift a child's block.
   */
  let removeLimits = $state<{ state: 'none' | 'loading' | 'ok' | 'unknown'; controls: RouterControls | null }>({
    state: 'none',
    controls: null
  });
  let removeAlsoLimits = $state(false);
  /** Not signed in to the target in this tab: it can only leave after a sign-in (HIL HW-6). */
  let removeSignedIn = $state(true);
  let removeDropOnly = $state(false);
  let removeLimitCount = $derived(limitedDeviceCount(removeLimits.controls ?? undefined));

  export function openRemoveModal(n: MeshNode) {
    removeTarget = n;
    removeRestoreSnapshot = false;
    removeAlsoLimits = false;
    removeDropOnly = false;
    removeSignedIn = isAgent || !n.ip || getBeaconAuthState(n.ip).authenticated;
    removeLimits = { state: 'none', controls: null };
    if (!isAgent && n.ip) void loadRemoveLimits(n.ip);
  }

  async function loadRemoveLimits(ip: string) {
    if (!getBeaconAuthState(ip).authenticated) {
      removeLimits = { state: 'unknown', controls: null };
      return;
    }
    removeLimits = { state: 'loading', controls: null };
    try {
      const controls = await loadRouterControls(ip, getBeaconClient(ip));
      if (removeTarget?.ip === ip) removeLimits = { state: 'ok', controls };
    } catch {
      if (removeTarget?.ip === ip) removeLimits = { state: 'unknown', controls: null };
    }
  }
  async function confirmRemoveBeacon() {
    if (!removeTarget || removingBeacon) return;
    removingBeacon = true;
    try {
      if (isAgent) {
        const restore = meshStatus?.mode !== 'monitor' && removeRestoreSnapshot;
        const r = await callChecked(MeshActionReply, 'flux.mesh', 'leave', { restore_snapshot: restore }, { retries: 0 });
        if (r.ok === false || r.ok === 0) throw new Error(r.message || tr('meshMembershipBanner.theRouterRefusedToLeave', 'The router refused to leave the mesh.'));
        if (restore && r.restored === false) toast(LEAVE_NETWORK.notRestored(`${LEAVE_NETWORK.left(false)}.`, r.note || ''), 'info', 8000);
        else toast(restore ? `${LEAVE_NETWORK.left(true)}. ${LEAVE_NETWORK.checking()}` : LEAVE_NETWORK.left(false), 'success');
        managedBeacon = null;
        removeTarget = null;
        await load(true);
        return;
      }
      if (!removeTarget.ip) return;
      // Clear limits first, while the session to that router still exists.
      if (removeAlsoLimits && removeLimits.controls) {
        await removeRouterLimits(removeLimits.controls, getBeaconClient(removeTarget.ip));
        const left = limitedDeviceCount(await loadRouterControls(removeTarget.ip, getBeaconClient(removeTarget.ip)));
        if (left)
          throw new Error(
            tr('beaconsRemoveModal.limitsForDeviceSAre', 'Limits for {left} device(s) are still on {ip}; the router was not removed.', { left, ip: removeTarget.name || removeTarget.ip })
          );
      }
      const res = await removeBeaconFromNetwork({
        ip: removeTarget.ip,
        ...(removeTarget.name !== undefined ? { name: removeTarget.name } : {}),
        ...(removeTarget.mode !== undefined ? { mode: removeTarget.mode } : {}),
        restoreSnapshot: removeRestoreSnapshot && !removeDropOnly,
        ...(removeTarget.online !== undefined ? { online: removeTarget.online } : {}),
        dropOnly: removeDropOnly,
        gatewayIp: apState?.lanIp || '',
        gatewayMask: apState?.lanNetmask || DEFAULT_NETMASK,
        usedIps: meshNodes.map((x) => x.ip || '').filter(Boolean)
      });
      if (res.needsSignIn) {
        // Nothing changed: open Manage (its sign-in panel), then the admin removes it again.
        toast(res.message, 'info', 8000);
        managedBeacon = managedFromNode(removeTarget, removeTarget.ip);
        removeTarget = null;
        return;
      }
      toast(res.message, res.gatewayRemoved ? (res.remoteCleared ? 'success' : 'info') : 'error');
      if (managedBeacon?.ip === removeTarget.ip && res.gatewayRemoved) managedBeacon = null;
      removeTarget = null;
      await load(true);
    } catch (e) {
      toast(errorText(e, tr('beaconsRemoveModal.couldNotRemoveBeacon', 'Could not remove beacon')), 'error');
    } finally {
      removingBeacon = false;
    }
  }
</script>

<Modal
  open={Boolean(removeTarget)}
  title={removeTarget
    ? isAgent
      ? LEAVE_NETWORK.title
      : `Remove ${removeTarget.name || removeTarget.ip}?`
    : tr('beaconsRemoveModal.removeBeacon2', 'Remove beacon?')}
  busy={removingBeacon}
  danger={true}
  confirmLabel={removingBeacon
    ? isAgent
      ? LEAVE_NETWORK.busyLabel
      : tr('beaconsRemoveModal.removing', 'Removing…')
    : isAgent
      ? LEAVE_NETWORK.confirmLabel
      : tr('beaconsRemoveModal.removeBeacon', 'Remove Beacon')}
  onConfirm={confirmRemoveBeacon}
  onCancel={() => {
    if (!removingBeacon) removeTarget = null;
  }}
>
  {#if removeTarget}
    <p class="hint u-m-0-0-12">
      {#if isMonitoredAgent}
        {LEAVE_NETWORK.monitored(removeTarget.ip || OPENWRT_LAN_IP)}
      {:else if isAgent}
        {LEAVE_NETWORK.adopted(removeTarget.ip || OPENWRT_LAN_IP)}
      {:else if removeTarget.mode === 'monitor'}
        {tr('beaconsRemoveModal.clearsMeshMonitoringMembershipFor', 'Clears mesh monitoring membership for')} <b class="mono">{removeTarget.ip}</b> {tr('beaconsRemoveModal.whileKeepingItsStandaloneRouter', 'while keeping its standalone router/Wi-Fi settings untouched.')}
      {:else}
        {tr('beaconsRemoveModal.removes', 'Removes')} <b class="mono">{removeTarget.ip}</b> {tr('beaconsRemoveModal.fromBeaconsAndTheWi', 'from Beacons and the Wi-Fi mesh while keeping its current Wi-Fi SSIDs, passwords, and Wired AP mode. If unreachable, Gateway drops its stale entry immediately.')}
      {/if}
    </p>
    {#if isAgent}
      <p class="hint u-m-0-0-12">{LEAVE_NETWORK.limitsNote}</p>
    {:else if removeLimits.state === 'loading'}
      <p class="hint u-m-0-0-12">{tr('beaconsRemoveModal.checkingForInternetLimitsOn', 'Checking for internet limits on this router…')}</p>
    {:else if removeLimits.state === 'unknown'}
      <p class="hint u-m-0-0-12">
        {tr('beaconsRemoveModal.anyInternetLimitsOnThis', 'Any internet limits on this router (parental pause, schedules, blocks) stay active. Sign in to it first to see or remove them.')}
      </p>
    {:else if removeLimits.state === 'ok' && removeLimitCount}
      <p class="hint u-m-0-0-8">
        {tr('beaconsRemoveModal.thisRouterKeepsInternetLimits', 'This router keeps internet limits for')} <b>{tr('beaconsRemoveModal.device', '{removeLimitCount} device{v}', { removeLimitCount, v: removeLimitCount === 1 ? '' : 's' })}</b> {tr('beaconsRemoveModal.parentalPauseSchedulesBlocksOr', '(parental pause, schedules, blocks or bandwidth). They stay active after removal and can still be changed in Flux on that router.')}
      </p>
      <label class="followlbl u-flex u-items-flex-start u-gap-8 u-fs-13-5 u-mb-12">
        <input type="checkbox" bind:checked={removeAlsoLimits} class="u-mt-3" />
        <span>{tr('beaconsRemoveModal.alsoDeleteTheseLimitsThose', 'Also delete these limits (those devices get unrestricted internet again)')}</span>
      </label>
    {/if}
    {#if !removeSignedIn && removeTarget.online !== false}
      <p class="hint u-m-0-0-8">
        {tr('beaconsRemoveModal.notSignedInLeave', 'You are not signed in to this router, so Remove first opens its sign-in. It can only leave the mesh (and restore its backup) once you are signed in.')}
      </p>
      <label class="followlbl u-flex u-items-flex-start u-gap-8 u-fs-13-5 u-mb-12">
        <input type="checkbox" bind:checked={removeDropOnly} class="u-mt-3" />
        <span>{tr('beaconsRemoveModal.dropOnlyLabel', "Only drop it from this list, without signing in (for a router you don't recognise). It keeps its mesh settings.")}</span>
      </label>
    {/if}
    {#if (isAgent ? meshStatus?.mode !== 'monitor' : removeTarget.mode !== 'monitor') && !removeDropOnly}
      <label class="followlbl u-flex u-items-flex-start u-gap-8 u-fs-13-5">
        <input type="checkbox" bind:checked={removeRestoreSnapshot} class="u-mt-3" />
        <span>{LEAVE_NETWORK.restoreLabel}</span>
      </label>
      {#if isAgent}<p class="hint u-m-6-0-0">{LEAVE_NETWORK.restoreHint}</p>{/if}
    {/if}
  {/if}
</Modal>
