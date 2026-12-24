<script lang="ts">
  import { tr } from '../lib/i18n';
  import { dialogFocus } from '../lib/a11y';
  import { untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import Modal from './Modal.svelte';
  import DrawerSummary from './drawer/DrawerSummary.svelte';
  import DrawerAddress from './drawer/DrawerAddress.svelte';
  import DrawerBandwidth from './drawer/DrawerBandwidth.svelte';
  import DrawerParental from './drawer/DrawerParental.svelte';
  import DrawerActions from './drawer/DrawerActions.svelte';
  import { monitoredDhcpOff, parentalChangeAllowed } from '../lib/meshMembership';
  import { inspectedDeviceMac, parentalTarget, bumpDeviceConfig, go, session } from '../lib/stores';
  import {
    loadDevices,
    reserveIp,
    removeReservation,
    renameDevice,
    setBlocked,
    wake,
    kickClient,
    type DeviceRow
  } from '../lib/devices';
  import { collectFleetSnapshot, type FleetBeaconNode, type FleetDeviceRow } from '../lib/fleet';
  import { beaconAuthStates } from '../lib/beaconSession';
  import { saveBandwidthLimit, removeBandwidthLimit } from '../lib/bandwidth';
  import { pauseDevice, scheduleDevice, clearDevice } from '../lib/parental';
  import { targetOwner, type ControlTarget } from '../lib/controlPlacement';
  import {
    changeLimits,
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
    bwSaveCheck,
    drawerRow,
    initialDraftIp,
    parentalDraftFrom,
    parentalKey,
    parentalPlan,
    type BwDraft,
    type ParentalDraft
  } from '../lib/deviceDrawer';
  import { nodeNameOf } from '../lib/nodeNames';
  import { signInNodeOrOpenManage } from '../lib/nodeSignIn';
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

  async function loadTarget(mac: string) {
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
      row = drawerRow(normMac, snap, list, controls, gatewayIp);
      if (row) {
        draftName = row.name === row.mac ? '' : row.name;
        draftIp = initialDraftIp(row);
        target = deviceTarget(normMac, controls, row, gatewayIp);
        const owner = targetOwner(target, gatewayIp);
        limits = limitsAt(controls, owner, normMac);
        flowOffloading = Boolean(controls[owner]?.flowOffloading);
        bw = bwDraftFrom(limits.bw ?? null);
        bwOrig = bwKey(bw);
        pd = parentalDraftFrom(limits.parental ?? null);
        pOrig = parentalKey(pd);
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
    change: (client: UbusClient) => Promise<void>,
    okMsg: string,
    failMsg: string,
    info = false
  ): Promise<boolean> {
    if (!row) return false;
    if (!gate.ok) {
      toast(gate.reason, 'error');
      return false;
    }
    const mac = row.mac;
    busy = true;
    try {
      await change(clientForTarget(target));
      toast(okMsg, info ? 'info' : 'success');
      bumpDeviceConfig();
      await loadTarget(mac);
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
    return onDeviceRouter((c) => renameDevice(mac, name, reserveId, c), 'Device renamed', 'Could not rename device');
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
      'Could not save static IP'
    );
  }
  function doUnreserve() {
    if (!row?.reserveId) return;
    const id = row.reserveId;
    void onDeviceRouter((c) => removeReservation(id, c), 'Static IP removed', 'Could not remove static IP', true);
  }

  /** One change on the router that owns this device's limits; success only once it is re-read there. */
  async function runChange(
    change: (client: UbusClient) => Promise<void>,
    applied: (l: DeviceLimits) => boolean,
    okMsg: string,
    failMsg: string
  ): Promise<boolean> {
    if (!row || !gate.ok) return false;
    const mac = row.mac;
    busy = true;
    let ok = false;
    try {
      await changeLimits(target, gatewayIp, mac.toUpperCase(), change, applied);
      toast(okMsg);
      ok = true;
    } catch (e) {
      toast(e instanceof Error && e.message ? `${failMsg}: ${e.message}` : failMsg, 'error');
    } finally {
      bumpDeviceConfig();
      await loadTarget(mac);
      busy = false;
    }
    return ok;
  }

  function doSaveBw(): Promise<boolean> {
    if (!row || !parentalChangeAllowed($monitoredDhcpOff, bw.enabled)) return Promise.resolve(false);
    const chk = bwSaveCheck(bw, row);
    if (!chk.ok) {
      toast(chk.error, 'error');
      return Promise.resolve(false);
    }
    const { limit } = chk;
    return runChange(
      (c) => saveBandwidthLimit(limit, c),
      (l) => l.bw?.enabled === limit.enabled,
      limit.enabled ? `Bandwidth limit saved for ${row.name}` : `Bandwidth limit paused for ${row.name}`,
      'Could not apply bandwidth limit'
    );
  }

  function doRemoveBw() {
    if (!row || !bwRule) return;
    const mac = row.mac;
    void runChange(
      (c) => removeBandwidthLimit(mac, c),
      (l) => !l.bw,
      `Bandwidth limit removed for ${row.name}`,
      'Could not remove bandwidth limit'
    );
  }

  function doPauseParental() {
    // HW-57: DrawerActions disables Pause on a Monitored AP with DHCP off; never write one here either.
    if (!row || $monitoredDhcpOff) return;
    const { mac, name } = row;
    const ids = pRule?.pauseIds ?? [];
    void runChange(
      (c) => pauseDevice(mac, name, ids, c),
      (l) => Boolean(l.parental?.paused),
      `Paused internet for ${name}`,
      'Could not pause device internet'
    );
  }

  function doResumeParental() {
    if (!row || !pRule?.pauseIds?.length) return;
    const ids = pRule.pauseIds;
    void runChange(
      (c) => clearDevice(ids, c),
      (l) => !l.parental?.paused,
      `Resumed internet for ${row.name}`,
      'Could not resume device internet'
    );
  }

  function doSaveParental(): Promise<boolean> {
    if (!row || !parentalChangeAllowed($monitoredDhcpOff, pd.enabled)) return Promise.resolve(false);
    const { mac, name } = row;
    const plan = parentalPlan(pd, pRule);
    if (plan.kind === 'error') {
      toast(plan.error, 'error');
      return Promise.resolve(false);
    } else if (plan.kind === 'schedule') {
      const ids = pRule?.scheduleIds ?? [];
      return runChange(
        (c) => scheduleDevice(mac, name, plan.days, plan.from, plan.to, ids, c),
        (l) => Boolean(l.parental?.scheduled),
        `Parental schedule saved for ${name}`,
        'Could not save parental schedule'
      );
    } else if (plan.kind === 'clear') {
      return runChange(
        (c) => clearDevice(plan.ids, c),
        (l) => !l.parental?.scheduled,
        `Parental schedule disabled for ${name}`,
        'Could not turn off parental schedule'
      );
    }
    return Promise.resolve(true);
  }

  function toggleBlock() {
    if (!row) return;
    const { mac, name } = row;
    const next = !limits.blocked;
    if (!parentalChangeAllowed($monitoredDhcpOff, next)) return;
    const blockId = limits.blockId;
    void runChange(
      (c) => setBlocked(mac, name, next, blockId, c),
      (l) => l.blocked === next,
      next ? `${name} blocked` : `${name} unblocked`,
      'Could not change block state'
    );
  }

  function openParental() {
    if (!row) return;
    const t = { mac: row.mac, name: row.name, ip: row.ip, kind: row.kind };
    close();
    parentalTarget.set(t);
    go('parental');
  }

  async function signIn(ip: string) {
    if ((await signInNodeOrOpenManage(ip)) && row) await loadTarget(row.mac);
  }
  async function doKick() {
    if (!row?.ifname) return;
    busy = true;
    try {
      await kickClient(row.ifname, row.mac, clientForAp(row.apIp, gatewayIp));
      toast(tr('deviceDrawer.disconnectedFromWiFi', 'Disconnected {name} from Wi-Fi', { name: row.name }));
      await loadTarget(row.mac);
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
    onclick={(e) => {
      if (e.target === e.currentTarget) close();
    }}
  >
    <div class="drawer" role="dialog" aria-modal="true" aria-label={tr('deviceDrawer.deviceDetails', 'Device details')} use:dialogFocus>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
        <b style="font-size:16px">{tr('deviceDrawer.deviceInspector', 'Device Inspector')}</b>
        <button class="btn icon-only ghost" type="button" onclick={close} aria-label={tr('deviceDrawer.closeDrawer', 'Close drawer')}>
          <Icon name="i-x" size={16} />
        </button>
      </div>

      {#if loading && !row}
        <div class="skel" style="height:56px"></div>
        <div class="skel" style="height:140px"></div>
      {:else if !row}
        <p class="hint">{tr('deviceDrawer.deviceDetailsNotFound', 'Device details not found.')}</p>
      {:else}
        <DrawerSummary {row} {limits} {fleetBeacons} {fleetSelf} />

        {#if !$session.readOnly}
          {#if !gate.ok}
            <div class="dr-note" role="status">
              <span>{gate.reason}</span>
              {#if signInIp}
                <button class="btn sm" type="button" onclick={() => signIn(signInIp)} disabled={busy}>{tr('common.signIn', 'Sign in')}</button>
              {/if}
            </div>
          {:else if target.kind === 'node'}
            <p class="dr-note" role="note">
              <span>
                {tr('deviceDrawer.itsNameStaticIpAnd', 'Its name, static IP and limits are kept on')} <b>{$nodeNameOf(target.ip, target.ip)}</b>{tr('deviceDrawer.thatRouterGivesItIts', ': that router gives it its network.')}
              </span>
            </p>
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
          <DrawerActions
            paused={Boolean(pRule?.paused)}
            blocked={limits.blocked}
            canKick={Boolean(row.ifname)}
            {busy}
            {canEdit}
            onPause={doPauseParental}
            onResume={doResumeParental}
            onToggleBlock={toggleBlock}
            onOpenParental={openParental}
            {doKick}
            {doWake}
          />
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
  .dr-note {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin: 0;
    padding: 10px 12px;
    border: 1px solid var(--warn);
    border-radius: 10px;
    background: var(--panel-2);
    font-size: 13px;
  }
  p.dr-note {
    border-color: var(--line-soft);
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
