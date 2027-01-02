<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import { pageMeta, goSub, subPath } from '../lib/stores';
  import { pickTab } from '../lib/subTabs';
  import { onMount, onDestroy, untrack } from 'svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import ParentalDeviceList from '../components/parental/ParentalDeviceList.svelte';
  import ParentalDeviceHead from '../components/parental/ParentalDeviceHead.svelte';
  import ParentalSchedule from '../components/parental/ParentalSchedule.svelte';
  import ParentalBandwidth from '../components/parental/ParentalBandwidth.svelte';
  import ParentalPeople from '../components/parental/ParentalPeople.svelte';
  import ParentalOnGateway from '../components/ParentalOnGateway.svelte';
  import ApSignInNote from '../components/ApSignInNote.svelte';
  import ParentalPlace from '../components/parental/ParentalPlace.svelte';
  import { monitoredDhcpOff } from '../lib/meshMembership';
  import type { Client } from '../lib/net';
  import { targetOwner, type ControlTarget } from '../lib/controlPlacement';
  import {
    clientForOwner,
    deviceGate,
    deviceTarget,
    limitsAt,
    mergedLimits,
    ownersOf,
    removeDeviceLimits,
    type DeviceLimits
  } from '../lib/fleetControls';
  import {
    bwDraftFrom,
    bwKey,
    parentalDraftFrom,
    parentalKey,
    type BwDraft,
    type ParentalDraft
  } from '../lib/deviceDrawer';
  import {
    bandwidthStep,
    pauseStep,
    removeBandwidthStep,
    removeParentalStep,
    resumeStep,
    runLimitStep,
    scheduleStep,
    toggleBlockStep,
    type LimitStep
  } from '../lib/limitChanges';
  import {
    clientForTarget,
    EMPTY_PARENTAL_DATA,
    filterClients,
    loadParentalData,
    PARENTAL_LUCI_ROWS,
    sortClients,
    type ParentalData
  } from '../lib/parentalView';
  import { beaconAuthStates } from '../lib/beaconSession';
  import { nodeNameOf } from '../lib/nodeNames';
  import { toast } from '../lib/toast';
  import { session, parentalTarget, deviceConfigTick, bumpDeviceConfig, type ParentalTarget } from '../lib/stores';
  import { registerUnsavedGuard, guardNavigation, type UnsavedGuard } from '../lib/unsaved';

  const SELF: ControlTarget = { kind: 'self' };

  let clients = $state<Client[]>([]);
  let data = $state<ParentalData>(EMPTY_PARENTAL_DATA);
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let devQuery = $state('');
  let selId = $state('');
  const pcTab = $derived(pickTab($subPath[0], ['by-device', 'people']));

  // Drafts and their saved form ('' until a device is selected, so nothing is dirty before that)
  let pd = $state<ParentalDraft>(parentalDraftFrom(null));
  let pOrig = $state('');
  let pSaved: ParentalDraft = parentalDraftFrom(null);
  let bw = $state<BwDraft>(bwDraftFrom(null));
  let bwOrig = $state('');

  function consumeParentalTarget(target: ParentalTarget | null) {
    if (!target) return;
    parentalTarget.set(null);
    const r = clientForTarget(target, clients);
    clients = r.clients;
    applySelect(r.match);
  }

  async function reload() {
    ({ data, clients } = await loadParentalData());
  }

  async function loadAll() {
    loading = true;
    try {
      await reload();
      if ($parentalTarget) consumeParentalTarget($parentalTarget);
      else if (!selId && clients[0]) applySelect(clients[0]);
      error = '';
    } catch {
      error = tr('parentalControls.couldNotReadConfiguration', 'Could not read configuration.');
    } finally {
      loading = false;
    }
  }
  async function refresh() {
    try {
      await reload();
    } catch {
      toast(tr('parentalControls.couldNotReReadThe', 'Could not re-read the limits'), 'error');
      return;
    }
    if (sel) syncDrafts(sel.mac);
  }
  let mounted = $state(false);
  let seenTick = $deviceConfigTick;
  onMount(() => {
    mounted = true;
    seenTick = $deviceConfigTick;
    void loadAll();
  });
  $effect(() => {
    const target = $parentalTarget;
    if (!loading && target) untrack(() => consumeParentalTarget(target));
  });
  $effect(() => {
    const tick = $deviceConfigTick;
    if (mounted && !loading && tick !== seenTick) {
      seenTick = tick;
      untrack(() => void refresh());
    }
  });

  /** Limits on the router that owns this device's limits. */
  function limitsFor(mac: string): DeviceLimits {
    const m = mac.toUpperCase();
    return limitsAt(data.controls, targetOwner(deviceTarget(m, data.controls, data.devByMac[m], data.selfIp), data.selfIp), mac);
  }
  function syncDrafts(mac: string) {
    const l = limitsFor(mac);
    pd = parentalDraftFrom(l.parental ?? null);
    pSaved = parentalDraftFrom(l.parental ?? null);
    pOrig = parentalKey(pd);
    bw = bwDraftFrom(l.bw ?? null);
    bwOrig = bwKey(bw);
  }

  function applySelect(c: Client) {
    selId = c.id;
    syncDrafts(c.mac);
  }
  function select(c: Client) {
    if (c.id === selId) return;
    guardNavigation(() => applySelect(c), [parentalGuard]);
  }
  const sel = $derived(clients.find((c) => c.id === selId) || null);
  const selMac = $derived(sel ? sel.mac.toUpperCase() : '');
  const selTarget = $derived(selMac ? deviceTarget(selMac, data.controls, data.devByMac[selMac], data.selfIp) : SELF);
  const selOwner = $derived(targetOwner(selTarget, data.selfIp));
  const selLimits = $derived(limitsAt(data.controls, selOwner, selMac));
  const selRule = $derived(selLimits.parental);
  const selBw = $derived(selLimits.bw ?? null);
  const selGate = $derived(
    deviceGate(selTarget, { nodes: data.beacons, auth: $beaconAuthStates, nameOf: $nodeNameOf })
  );
  const nameOf = $derived((ip: string) => $nodeNameOf(ip, data.beacons.find((b) => b.ip === ip)?.name || ip));
  const selOwnerName = $derived(nameOf(selOwner));
  // Limits on a router that no longer forwards this device (it moved): they do nothing there now.
  const strayOwners = $derived(selMac ? ownersOf(data.controls, selMac).filter((o) => o !== selOwner) : []);
  const canEdit = $derived(!$session.readOnly && selGate.ok);
  // Routers this page cannot read: devices they route themselves, and limits kept on them, are missing.
  const lockedNodes = $derived(data.beacons.filter((b) => b.reachable && !$beaconAuthStates[b.ip]?.authenticated));
  const schedDirty = $derived(Boolean(sel && pOrig && parentalKey(pd) !== pOrig));
  const bwDirty = $derived(Boolean(sel && bwOrig && bwKey(bw) !== bwOrig));

  const mergedByMac = $derived(
    Object.fromEntries(clients.map((c) => [c.mac.toUpperCase(), mergedLimits(data.controls, c.mac)]))
  );
  const filteredClients = $derived(filterClients(sortClients(clients, mergedByMac), devQuery));

  function notifyOtherScreens() {
    seenTick = $deviceConfigTick + 1;
    bumpDeviceConfig();
  }

  /** One change on the router that owns the device's limits; success only once it is re-read there. */
  async function runChange(step: LimitStep): Promise<boolean> {
    if (!sel || !selGate.ok) return false;
    const done = async () => {
      notifyOtherScreens();
      await refresh();
      busy = false;
    };
    return runLimitStep(step, { target: selTarget, selfIp: data.selfIp, mac: selMac }, { start: () => (busy = true), done });
  }
  const dev = $derived({ mac: selMac, name: sel?.name ?? '', reservedIp: data.devByMac[selMac]?.reservedIp ?? null });
  const pause = () => void runChange(pauseStep(dev, selLimits, $monitoredDhcpOff));
  const resume = () => void runChange(resumeStep(dev, selLimits));
  let blockConfirmOpen = $state(false);
  const toggleBlock = () => {
    if (selLimits.blocked) {
      void runChange(toggleBlockStep(dev, selLimits, $monitoredDhcpOff));
      return;
    }
    blockConfirmOpen = true;
  };
  const confirmBlock = () => {
    blockConfirmOpen = false;
    void runChange(toggleBlockStep(dev, selLimits, $monitoredDhcpOff));
  };
  const saveSchedule = () => runChange(scheduleStep(dev, selLimits, pd, $monitoredDhcpOff));
  const saveBandwidth = () => runChange(bandwidthStep(dev, bw, $monitoredDhcpOff));
  const removeBw = () => void runChange(removeBandwidthStep(dev, selLimits));
  const removeLimits = () => void runChange(removeParentalStep(selLimits));

  const parentalGuard: UnsavedGuard = {
    label: 'Parental Controls & Bandwidth',
    isDirty: () => canEdit && (schedDirty || bwDirty),
    save: async () => {
      if (schedDirty && !(await saveSchedule())) return false;
      if (bwDirty && !(await saveBandwidth())) return false;
      return true;
    },
    discard: () => {
      if (pOrig) pd = { ...pSaved, days: [...pSaved.days] };
      if (sel) bw = bwDraftFrom(limitsFor(sel.mac).bw ?? null);
    }
  };
  onDestroy(registerUnsavedGuard(parentalGuard));

  /** Clears limits left on a router that no longer forwards this device. */
  async function removeStray(owner: string) {
    if (!sel) return;
    const mac = selMac;
    busy = true;
    try {
      await removeDeviceLimits(mac, limitsAt(data.controls, owner, mac), clientForOwner(owner, data.selfIp));
      notifyOtherScreens();
      await refresh();
      const left = ownersOf(data.controls, mac).includes(owner);
      toast(left ? 'Some leftover limits could not be removed' : 'Leftover limits removed', left ? 'error' : 'success');
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Could not remove leftover limits', 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('parentalControls.pauseADeviceSInternet', 'Pause a device\'s internet immediately or set bedtime/study-hour blocks (supports overnight schedules).')}</p>
  </div>
</div>

{#if $monitoredDhcpOff}
  <ParentalOnGateway />
{/if}

<div class="seg u-mb-16" use:tabStrip role="tablist" aria-label={tr('parentalControls.modeTabs', 'Parental data.controls view')}>
  <button
    type="button"
    role="tab"
    aria-selected={pcTab === 'by-device'}
    class:active={pcTab === 'by-device'}
    onclick={() => goSub([])}
  >
    {tr('parentalControls.tabDevices', 'By device')}
  </button>
  <button
    type="button"
    role="tab"
    aria-selected={pcTab === 'people'}
    class:active={pcTab === 'people'}
    onclick={() => goSub(['people'])}
  >
    {tr('parentalControls.tabPeople', 'People')}
  </button>
</div>

{#if pcTab === 'people'}
  <ParentalPeople
    devices={clients
      .filter((c) => c.mac)
      .map((c) => ({ mac: c.mac, name: c.name || c.ip || c.mac }))}
  />
{:else if loading}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12"><div class="skel u-h-120"></div></div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b u-text-center u-p-40">
      <p class="u-c-crit-text u-m-0-0-14">{error}</p>
      <button class="btn primary" onclick={loadAll}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  <ApSignInNote nodes={lockedNodes} disabled={busy} onSignedIn={refresh}>
    {tr(
      'parentalControls.signInWhy',
      'Devices on a network of their own there, and limits kept there, are not shown until you sign in.'
    )}
  </ApSignInNote>
  <div class="pc-grid">
    <ParentalDeviceList
      {clients}
      filtered={filteredClients}
      {mergedByMac}
      apByMac={data.apByMac}
      apIpByMac={data.apIpByMac}
      fleetBeacons={data.beacons}
      fleetSelf={data.self}
      {selId}
      bind:query={devQuery}
      onSelect={select}
    />

    <div class="panel pc-detail">
      <div class="panel-b">
        {#if sel}
          <ParentalDeviceHead
            {sel}
            merged={mergedByMac[selMac]}
            apName={data.apByMac[selMac] || ''}
            apIp={data.apIpByMac[selMac]}
            fleetBeacons={data.beacons}
            fleetSelf={data.self}
            paused={Boolean(selRule?.paused)}
            blocked={selLimits.blocked}
            {busy}
            {canEdit}
            onPause={pause}
            onResume={resume}
            onToggleBlock={toggleBlock}
          />

          <ParentalPlace
            gate={selGate}
            onNode={selTarget.kind === 'node'}
            self={selTarget.kind === 'self'}
            ownerName={selOwnerName}
            strays={strayOwners.map((ip) => ({ ip, name: nameOf(ip) }))}
            {busy}
            onSignedIn={refresh}
            onRemoveStray={removeStray}
          />

          <ParentalSchedule
            bind:draft={pd}
            hasRule={Boolean(selRule)}
            {busy}
            {canEdit}
            dirty={schedDirty}
            onSave={() => void saveSchedule()}
            onRemoveAll={removeLimits}
          />
          <ParentalBandwidth
            bind:draft={bw}
            hasRule={Boolean(selBw)}
            flowOffloading={Boolean(data.controls[selOwner]?.flowOffloading)}
            {busy}
            {canEdit}
            dirty={bwDirty}
            onSave={() => void saveBandwidth()}
            onRemove={removeBw}
          />
        {:else}
          <p class="hint">{tr('parentalControls.selectADevice', 'Select a device.')}</p>
        {/if}
      </div>
    </div>
  </div>

  <LuciMap maxWidth="960px" rows={PARENTAL_LUCI_ROWS} />
{/if}

<Modal
  open={blockConfirmOpen}
  title={tr('parentalControls.blockConfirmTitle', 'Block internet for this device?')}
  message={sel
    ? tr('parentalControls.blockConfirmBody', 'You may be blocking the device you are using. Flux cannot reliably tell which device this browser is on. Blocking {name} will cut its internet access right away.', { name: sel.name })
    : ''}
  confirmLabel={tr('parentalDeviceHead.blockInternet', 'Block Internet')}
  danger={true}
  {busy}
  onConfirm={confirmBlock}
  onCancel={() => {
    blockConfirmOpen = false;
  }}
/>

<style>
  /* The detail card is narrow beside the device list (≈820–1200 px): stack label over control there,
     as .form-row does on phones, so the Blocked days chips never spill out of the card. */
  .pc-detail {
    container-type: inline-size;
    min-width: 0;
  }
  @container (max-width: 620px) {
    .pc-detail :global(.form-row) {
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
    }
  }
  /* Shared by the list, header, schedule and bandwidth parts (src/components/parental/). */
  :global(.pc-grid .pc-disabled) {
    opacity: 0.45;
    pointer-events: none;
    transition: opacity 0.15s;
  }
  :global(.pc-grid .pc-bw-head) {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
  }
  :global(.pc-grid .dev-flags) {
    display: flex;
    gap: 5px;
    flex-wrap: wrap;
    margin-top: 5px;
  }
  :global(.pc-grid .dev-flags .statechip) {
    padding: 1px 7px;
    font-size: 11px;
  }
</style>
