<script lang="ts">
  import { tr } from '../lib/i18n';
  import { dialogFocus } from '../lib/a11y';
  import { closing } from '../lib/uiMotion';
  import { untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import Notice from './Notice.svelte';
  import Modal from './Modal.svelte';
  import DrawerSummary from './drawer/DrawerSummary.svelte';
  import DrawerAddress from './drawer/DrawerAddress.svelte';
  import DrawerBandwidth from './drawer/DrawerBandwidth.svelte';
  import DrawerParental from './drawer/DrawerParental.svelte';
  import DrawerActions from './drawer/DrawerActions.svelte';
  import { monitoredDhcpOff } from '../lib/meshMembership';
  import { inspectedDeviceMac, parentalTarget, bumpDeviceConfig, go, session } from '../lib/stores';
  import {
    loadDevices,
    reserveIp,
    removeReservation,
    renameDevice,
    wake,
    kickClient,
    type DeviceRow
  } from '../lib/devices';
  import { collectFleetSnapshot, type FleetBeaconNode, type FleetDeviceRow } from '../lib/fleet';
  import { beaconAuthStates } from '../lib/beaconSession';
  import { targetOwner, type ControlTarget } from '../lib/controlPlacement';
  import {
    clientForAp,
    clientForTarget,
    deviceGate,
    deviceTarget,
    limitsAt,
    loadFleetControls,
    type DeviceLimits,
    type FleetControls
  } from '../lib/fleetControls';
  import {
    bwDraftFrom,
    bwKey,
    draftsToKeep,
    drawerRow,
    rowAfterReload,
    initialDraftIp,
    parentalDraftFrom,
    parentalKey,
    type BwDraft,
    type DrawerDrafts,
    type DrawerField,
    type ParentalDraft
  } from '../lib/deviceDrawer';
  import {
    bandwidthStep,
    pauseStep,
    removeBandwidthStep,
    resumeStep,
    runLimitStep,
    scheduleStep,
    toggleBlockStep,
    type LimitStep
  } from '../lib/limitChanges';
  import { nodeNameOf } from '../lib/nodeNames';
  import ApSignInNote from './ApSignInNote.svelte';
  import Loading from './Loading.svelte';
  import type { UbusClient } from '../lib/ubus';
  import { isIpv4 } from '../lib/validate';
  import { failText, toast } from '../lib/toast';
  import { guardNavigation, registerUnsavedGuard, type UnsavedGuard } from '../lib/unsaved';

  let row = $state<FleetDeviceRow | null>(null);
  let fleetBeacons = $state<FleetBeaconNode[]>([]);
  let gatewayIp = $state('');
  let fleetSelf = $state<{ ip?: string; role?: string; mode?: string; controllerIp?: string }>({});
  let loading = $state(false);
  let busy = $state(false);
  let draftName = $state('');
  let draftIp = $state('');
  let confirmUnreserve = $state(false);
  let controls = $state<FleetControls>({});
  let target = $state<ControlTarget>({ kind: 'self' });
  let limits = $state<DeviceLimits>({ blocked: false, blockId: null, parental: undefined, bw: undefined });
  let flowOffloading = $state(false);

  // Drafts and their saved form ('' until a device is loaded, so nothing is dirty before that)
  let bw = $state<BwDraft>(bwDraftFrom(null));
  let bwOrig = $state('');
  let pd = $state<ParentalDraft>(parentalDraftFrom(null));
  let pOrig = $state('');
  const bwRule = $derived(limits.bw ?? null);
  const pRule = $derived(limits.parental ?? null);
  const bwDirty = $derived(bwOrig !== '' && bwKey(bw) !== bwOrig);
  const pDirty = $derived(pOrig !== '' && parentalKey(pd) !== pOrig);

  $effect(() => {
    const mac = $inspectedDeviceMac;
    if (mac) untrack(() => void loadTarget(mac));
    else row = null;
  });

  const drafts = (): DrawerDrafts => ({ name: draftName, ip: draftIp, bw: bwKey(bw), parental: parentalKey(pd) });
  /** The forms as a change starts; the reload after it uses this to leave other typing alone (HW-72). */
  function markDrafts(saved: DrawerField | null) {
    const atStart = drafts();
    const dirtyAtStart = { name: nameDirty, ip: ipDirty, bw: bwDirty, parental: pDirty };
    return () => draftsToKeep({ atStart, now: drafts(), dirtyAtStart, saved });
  }

  /** `kept`: fields to leave as typed (reload after a change); none when another device is opened. */
  async function loadTarget(mac: string, kept: () => Set<DrawerField> = () => new Set()) {
    loading = true;
    confirmUnreserve = false;
    try {
      const normMac = mac.toUpperCase();
      const [snap, list] = await Promise.all([
        collectFleetSnapshot().catch(() => null),
        loadDevices().catch(() => [] as DeviceRow[])
      ]);
      gatewayIp = snap?.gatewayIp || '';
      controls = await loadFleetControls(gatewayIp, snap?.beacons ?? []).catch(() => ({}));
      fleetBeacons = snap?.beacons ?? [];
      fleetSelf = {
        ...(snap?.gatewayIp !== undefined ? { ip: snap.gatewayIp } : {}),
        ...(snap?.meshRole !== undefined ? { role: snap.meshRole } : {}),
        ...(snap?.meshMode !== undefined ? { mode: snap.meshMode } : {}),
        ...(snap?.controllerIp !== undefined ? { controllerIp: snap.controllerIp } : {})
      };
      row = rowAfterReload(normMac, drawerRow(normMac, snap, list, controls, gatewayIp), row);
      if (row) {
        const keep = kept();
        if (!keep.has('name')) draftName = row.name === row.mac ? '' : row.name;
        if (!keep.has('ip')) draftIp = initialDraftIp(row);
        target = deviceTarget(normMac, controls, row, gatewayIp);
        const owner = targetOwner(target, gatewayIp);
        limits = limitsAt(controls, owner, normMac);
        flowOffloading = Boolean(controls[owner]?.flowOffloading);
        const savedBw = bwDraftFrom(limits.bw ?? null);
        bwOrig = bwKey(savedBw);
        if (!keep.has('bw')) bw = savedBw;
        const savedPd = parentalDraftFrom(limits.parental ?? null);
        pOrig = parentalKey(savedPd);
        if (!keep.has('parental')) pd = savedPd;
      }
    } catch {
      row = null;
    } finally {
      loading = false;
    }
  }

  // Unsaved drafts (name, static IP, bandwidth, parental) are guarded like any screen's form.
  const nameDirty = $derived(!!row && draftName !== (row.name === row.mac ? '' : row.name));
  const ipDirty = $derived(!!row && draftIp !== initialDraftIp(row));
  const guard: UnsavedGuard = {
    label: tr('deviceDrawer.unsavedLabel', 'Device settings'),
    isDirty: () => !!$inspectedDeviceMac && canEdit && (nameDirty || ipDirty || bwDirty || pDirty),
    save: async () => {
      let ok = true;
      if (nameDirty) ok = (await doRename()) && ok;
      if (ipDirty && ok) ok = (await doReserve()) && ok;
      if (bwDirty && ok) ok = (await doSaveBw()) && ok;
      if (pDirty && ok) ok = (await doSaveParental()) && ok;
      return ok;
    },
    discard: () => {
      if (row) {
        draftName = row.name === row.mac ? '' : row.name;
        draftIp = initialDraftIp(row);
      }
      bw = bwDraftFrom(limits.bw ?? null);
      pd = parentalDraftFrom(limits.parental ?? null);
    }
  };
  $effect(() => registerUnsavedGuard(guard));

  function close() {
    guardNavigation(() => inspectedDeviceMac.set(null), [guard]);
  }
  function onKey(e: KeyboardEvent) {
    if ($inspectedDeviceMac && e.key === 'Escape') close();
  }

  const gate = $derived(deviceGate(target, { nodes: fleetBeacons, auth: $beaconAuthStates, nameOf: $nodeNameOf }));
  const signInIp = $derived(gate.ok ? '' : (gate.signInIp ?? ''));
  const canEdit = $derived(!$session.readOnly && gate.ok);

  /** Runs a DHCP-reservation change (name / static IP) on the router that hands out this device's address. */
  async function onDeviceRouter(
    /** May return a remark for the person; it follows okMsg. */
    change: (client: UbusClient) => Promise<string | void>,
    okMsg: string,
    failMsg: string,
    saved: DrawerField,
    info = false
  ): Promise<boolean> {
    if (!row) return false;
    if (!gate.ok) {
      toast(gate.reason, 'error');
      return false;
    }
    const mac = row.mac;
    const kept = markDrafts(saved);
    busy = true;
    try {
      const note = await change(clientForTarget(target));
      toast(note ? `${okMsg}. ${note}` : okMsg, info ? 'info' : 'success');
      bumpDeviceConfig();
      await loadTarget(mac, kept);
      return true;
    } catch (e) {
      toast(failText(failMsg, e), 'error');
      return false;
    } finally {
      busy = false;
    }
  }
  function doRename(): Promise<boolean> {
    if (!row) return Promise.resolve(false);
    const { mac, reserveId } = row;
    const name = draftName;
    return onDeviceRouter((c) => renameDevice(mac, name, reserveId, c), 'Device renamed', 'Could not rename device', 'name');
  }
  function doReserve(): Promise<boolean> {
    if (!row) return Promise.resolve(false);
    if (!isIpv4(draftIp)) {
      toast(tr('deviceDrawer.enterAValidIpv4Address', 'Enter a valid IPv4 address'), 'error');
      return Promise.resolve(false);
    }
    const { mac, name, reserveId } = row;
    const ip = draftIp.trim();
    return onDeviceRouter(
      (c) => reserveIp(mac, ip, name, reserveId, c),
      `Static IP ${ip} saved`,
      'Could not save static IP',
      'ip'
    );
  }
  function doUnreserve() {
    if (!row?.reserveId) return;
    const id = row.reserveId;
    void onDeviceRouter((c) => removeReservation(id, c), 'Static IP removed', 'Could not remove static IP', 'ip', true);
  }

  /** One change on the router that owns this device's limits; success only once it is re-read there. */
  async function runChange(step: LimitStep, saved: DrawerField | null): Promise<boolean> {
    if (!row || !gate.ok) return false;
    const mac = row.mac;
    const kept = markDrafts(saved);
    const done = async () => {
      bumpDeviceConfig();
      await loadTarget(mac, kept);
      busy = false;
    };
    return runLimitStep(step, { target, selfIp: gatewayIp, mac }, { start: () => (busy = true), done });
  }
  /** Builds the step for the shown device ('refused' when there is none). */
  const change = (step: (dev: FleetDeviceRow) => LimitStep, saved: DrawerField | null = null) =>
    runChange(row ? step(row) : 'refused', saved);
  const doSaveBw = () => change((d) => bandwidthStep(d, bw, $monitoredDhcpOff), 'bw');
  const doRemoveBw = () => void change((d) => removeBandwidthStep(d, limits), 'bw');
  const doPauseParental = () => void change((d) => pauseStep(d, limits, $monitoredDhcpOff));
  const doResumeParental = () => void change((d) => resumeStep(d, limits));
  const doSaveParental = () => change((d) => scheduleStep(d, limits, pd, $monitoredDhcpOff), 'parental');
  const toggleBlock = () => void change((d) => toggleBlockStep(d, limits, $monitoredDhcpOff));

  function openParental() {
    if (!row) return;
    const t = { mac: row.mac, name: row.name, ip: row.ip, kind: row.kind };
    close();
    parentalTarget.set(t);
    go('parental-controls');
  }

  async function doKick() {
    if (!row?.ifname) return;
    busy = true;
    try {
      await kickClient(row.ifname, row.mac, clientForAp(row.apIp, gatewayIp));
      toast(tr('deviceDrawer.disconnectedFromWiFi', 'Disconnected {name} from Wi-Fi', { name: row.name }));
      await loadTarget(row.mac, markDrafts(null));
    } catch {
      toast(tr('deviceDrawer.couldNotDisconnectWiFi', 'Could not disconnect Wi-Fi client'), 'error');
    } finally {
      busy = false;
    }
  }
  async function doWake() {
    if (!row) return;
    busy = true;
    try {
      await wake(row.mac);
      toast(tr('deviceDrawer.wakeSignalSentTo', 'Wake signal sent to {name}', { name: row.name }));
    } catch {
      toast(tr('deviceDrawer.couldNotWakeDeviceInstall', 'Could not wake device — install etherwake'), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<svelte:window onkeydown={onKey} />

{#if $inspectedDeviceMac}
  <div
    class="drawer-back"
    role="presentation"
    use:closing
    onclick={(e) => {
      if (e.target === e.currentTarget) close();
    }}
  >
    <div class="drawer" role="dialog" aria-modal="true" aria-label={tr('deviceDrawer.deviceDetails', 'Device details')} use:dialogFocus>
      <div class="u-flex u-items-center u-justify-space-between u-gap-10">
        <b class="u-fs-16">{tr('deviceDrawer.deviceInspector', 'Device Inspector')}</b>
        <button class="btn icon-only ghost" type="button" onclick={close} aria-label={tr('deviceDrawer.closeDrawer', 'Close drawer')}>
          <Icon name="i-x" size={16} />
        </button>
      </div>

      {#if loading && !row}
        <Loading at="device" inline />
      {:else if !row}
        <p class="hint">{tr('deviceDrawer.deviceDetailsNotFound', 'Device details not found.')}</p>
      {:else}
        <DrawerSummary {row} {limits} {fleetBeacons} {fleetSelf}>
          {#if !$session.readOnly}
            <DrawerActions
              paused={Boolean(pRule?.paused)}
              blocked={limits.blocked}
              canKick={Boolean(row.ifname)}
              {busy}
              {canEdit}
              onPause={doPauseParental}
              onResume={doResumeParental}
              onToggleBlock={toggleBlock}
              {doKick}
              {doWake}
            />
          {/if}
        </DrawerSummary>

        {#if !$session.readOnly}
          {#if signInIp}
            <ApSignInNote nodes={[{ ip: signInIp }]} disabled={busy} onSignedIn={() => row && loadTarget(row.mac)}>
              {tr(
                'parentalControls.signInToChange',
                'It gives this device its internet and keeps its limits. Sign in to change them.'
              )}
            </ApSignInNote>
          {:else if !gate.ok}
            <Notice class="u-m-0">{gate.reason}</Notice>
          {:else if target.kind === 'node'}
            <Notice tone="info" role="note" class="u-m-0">
              {tr('deviceDrawer.itsNameStaticIpAnd', 'Its name, static IP and limits are kept on')} <b>{$nodeNameOf(target.ip, target.ip)}</b>{tr('deviceDrawer.thatRouterGivesItIts', ': that router gives it its network.')}
            </Notice>
          {/if}

          <DrawerAddress
            {row}
            bind:draftName
            bind:draftIp
            {busy}
            gateOk={gate.ok}
            onRename={doRename}
            onReserve={doReserve}
            onUnreserve={() => (confirmUnreserve = true)}
          />
          <DrawerBandwidth
            bind:draft={bw}
            {busy}
            {canEdit}
            hasRule={Boolean(bwRule)}
            dirty={bwDirty}
            {flowOffloading}
            onSave={doSaveBw}
            onRemove={doRemoveBw}
          />
          <DrawerParental bind:draft={pd} rule={pRule} {busy} {canEdit} dirty={pDirty} onSave={doSaveParental} />
          <button class="btn dr-wide" type="button" onclick={openParental}>
            <Icon name="i-kids" size={16} />
            {tr('drawerActions.openParentalControlsPage', 'Open Parental Controls page')}
          </button>
        {/if}
      {/if}
    </div>
  </div>
{/if}

<Modal
  open={confirmUnreserve}
  title={row ? `Delete static IP for ${row.name}?` : tr('deviceDrawer.deleteStaticIp', 'Delete static IP?')}
  message={row
    ? `Removes static DHCP reservation ${row.reservedIp} (${row.mac}) from /etc/config/dhcp. This device stays connected and will get a dynamic DHCP IP on its next renewal.`
    : ''}
  confirmLabel={tr('common.deleteStaticIp', 'Delete static IP')}
  danger={true}
  {busy}
  onCancel={() => {
    confirmUnreserve = false;
  }}
  onConfirm={() => {
    confirmUnreserve = false;
    doUnreserve();
  }}
/>

<style>
  /* The drawer is a scrolling column: without this a single button is squeezed to fit. */
  .dr-wide {
    flex: none;
  }
  /* Shared by the bandwidth and parental sections (src/components/drawer/). */
  :global(.drawer .dr-head) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  :global(.drawer .dr-grid2) {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  :global(.drawer .dr-disabled) {
    opacity: 0.45;
    pointer-events: none;
    transition: opacity 0.15s;
  }
  @media (max-width: 400px) {
    :global(.drawer .dr-grid2) {
      grid-template-columns: 1fr;
    }
  }
</style>
