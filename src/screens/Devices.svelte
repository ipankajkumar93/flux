<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  // Devices: every device on the network with static IP, block, kick and wake. This file loads and
  // polls the list; src/components/devices/ renders it, src/lib/devicesView.ts holds the filters.
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy, untrack } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import Modal from '../components/Modal.svelte';
  import DeviceFilterBars from '../components/devices/DeviceFilterBars.svelte';
  import DevicesDetails from '../components/devices/DevicesDetails.svelte';
  import DevicesTable from '../components/devices/DevicesTable.svelte';
  import DevicesUnlockModal from '../components/devices/DevicesUnlockModal.svelte';
  import DevicesAddModal from '../components/devices/DevicesAddModal.svelte';
  import StaticOnGateway from '../components/StaticOnGateway.svelte';
  import { meshMembership, monitoredDhcpOff, parentalChangeAllowed, staticLeasePlace } from '../lib/meshMembership';
  import type { DeviceRow } from '../lib/devices';
  import {
    apRoleClass,
    exportFleetDevicesCsv,
    exportFleetDevicesJson,
    FLEET_DEFAULT_POLL_MS,
    formatSelfRouterLabel,
    type FleetDeviceRow
  } from '../lib/fleet';
  import type { FleetControls } from '../lib/fleetControls';
  import {
    EMPTY_DEVICES,
    mergeDevices,
    readDevices,
    recallDevices,
    rememberDevices,
    type DevicesData
  } from '../lib/devicesPage';
  import { beaconAuthStates } from '../lib/beaconSession';
  import { deviceConfigTick, bumpDeviceConfig, pendingDevicesApFilter, session } from '../lib/stores';
  import { downloadText } from '../lib/download';
  import { nodeNameOf } from '../lib/nodeNames';
  import {
    FILTERS,
    apOptions,
    applicableWifiBands,
    connOptions,
    filterDevices,
    keepOffered,
    statusFilter,
    togglePill,
    type ConnFilter,
    type DeviceFilter
  } from '../lib/devicesView';
  import {
    kickDevice,
    renameDeviceAt,
    reserveDevice,
    toggleBlockAt,
    unreserveDevice,
    wakeDevice,
    type DeviceCtx
  } from '../lib/devicesRun';

  let data = $state<DevicesData>(EMPTY_DEVICES);
  let controls: FleetControls = {};
  let loading = $state(true);
  let refreshing = $state(false);
  let error = $state('');
  let busy = $state('');
  let editing = $state('');
  let draftName = $state('');
  let query = $state('');
  let filter = $state<DeviceFilter>('all');
  let connFilters = $state<Exclude<ConnFilter, 'all'>[]>([]);
  let apFilters = $state<string[]>([]);
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  let unlockModalOpen = $state(false);
  let showAdd = $state(false);
  let unreserveTarget = $state<DeviceRow | null>(null);

  // A poll skips while a load is running, but a reload after a save (force) must not be skipped, and only
  // the newest load may write the screen so an older poll cannot show stale rows (C-67).
  let loadSeq = 0;
  async function load(silent = false, force = false) {
    if (silent && !force && (loading || refreshing)) return;
    const seq = ++loadSeq;
    if (!silent) loading = true;
    else refreshing = true;
    try {
      const fresh = await readDevices(controls);
      if (seq !== loadSeq) return;
      controls = fresh.controls;
      data = mergeDevices(fresh.data, data.rows, force);
      error = '';
      rememberDevices($state.snapshot(data));
    } catch {
      if (!silent) error = tr('devices.couldNotReadTheDevice', 'Could not read the device list from the router.');
    } finally {
      if (!silent) loading = false;
      refreshing = false;
    }
  }

  function resetPollTimer() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void load(true);
    }, FLEET_DEFAULT_POLL_MS);
  }

  let mounted = false;
  let seenTick = $deviceConfigTick;
  onMount(() => {
    mounted = true;
    seenTick = $deviceConfigTick;
    // Instant revisit: render the session snapshot, then refresh silently.
    const known = recallDevices();
    if (known) {
      data = known;
      loading = false;
      void load(true);
    } else {
      void load();
    }
    resetPollTimer();
  });
  onDestroy(() => {
    clearInterval(pollTimer);
  });

  // A deep link from another screen (Overview, Beacons) opens the list filtered to one AP.
  $effect(() => {
    const ap = $pendingDevicesApFilter;
    if (!ap) return;
    apFilters = [ap];
    pendingDevicesApFilter.set(null);
  });

  // A device control changed elsewhere (drawer, Overview): refresh silently.
  $effect(() => {
    const tick = $deviceConfigTick;
    untrack(() => {
      if (!mounted || tick === seenTick) return;
      seenTick = tick;
      void load(true);
    });
  });

  // AP names render through the shared store (renames show without waiting for the next poll).
  const selfName = $derived($nodeNameOf(data.gatewayIp, ''));
  const liveSelfLabel = $derived(selfName ? formatSelfRouterLabel(selfName, data.meshRole) : data.selfLabel);
  const namedRows = $derived(
    data.rows.map((r) =>
      !r.apIp || !r.online ? r : { ...r, apName: r.apIp === data.gatewayIp ? liveSelfLabel : $nodeNameOf(r.apIp, r.apName) }
    )
  );
  const statusRows = $derived(statusFilter(namedRows, filter, data.limits));
  const connOpts = $derived(connOptions(statusRows, applicableWifiBands(data.radios, data.rows)));
  const apOpts = $derived(
    apOptions(statusRows, {
      gatewayIp: data.gatewayIp,
      selfLabel: liveSelfLabel,
      meshRole: data.meshRole,
      meshMode: data.meshMode,
      controllerIp: data.controllerIp,
      controllerLabel: data.controllerLabel,
      beacons: data.beacons,
      nameOf: $nodeNameOf
    })
  );
  const filtered = $derived(filterDevices(statusRows, apFilters, connFilters, query));

  // Wait until fleet beacons have loaded before pruning unknown AP filters so deep links persist
  $effect(() => {
    if (!loading && apFilters.length) {
      const kept = keepOffered(apFilters, apOpts);
      if (kept !== apFilters) apFilters = kept;
    }
  });
  // Offline devices have no connection; otherwise drop connection pills no longer offered.
  $effect(() => {
    if (filter === 'offline') {
      if (connFilters.length) connFilters = [];
    } else if (connFilters.length) {
      const kept = keepOffered(connFilters, connOpts);
      if (kept !== connFilters) connFilters = kept;
    }
  });

  function apRoleCls(ip: string): string {
    return apRoleClass(data.beacons, ip, { ip: data.gatewayIp, role: data.meshRole, mode: data.meshMode, controllerIp: data.controllerIp });
  }

  function notifyOtherScreens() {
    seenTick = $deviceConfigTick + 1;
    bumpDeviceConfig();
  }

  const ctx = (): DeviceCtx => ({
    controls,
    gatewayIp: data.gatewayIp,
    gateCtx: { nodes: data.beacons, auth: $beaconAuthStates, nameOf: $nodeNameOf }
  });
  const markBusy = (r: DeviceRow) => () => (busy = r.mac);

  function setDraftIp(mac: string, value: string) {
    const row = data.rows.find((x) => x.mac === mac);
    if (row) row.draftIp = value;
  }
  /** After a saved change: tell other screens, then a forced reload (a poll may not skip it). */
  async function saved() {
    notifyOtherScreens();
    await load(true, true);
  }
  async function doReserve(r: DeviceRow) {
    try {
      if (await reserveDevice(r, ctx(), markBusy(r))) await saved();
    } finally {
      busy = '';
    }
  }
  async function confirmUnreserve() {
    const r = unreserveTarget;
    unreserveTarget = null;
    if (!r?.reserveId) return;
    try {
      if (await unreserveDevice(r, ctx(), markBusy(r))) await saved();
    } finally {
      busy = '';
    }
  }
  async function toggleBlock(r: FleetDeviceRow) {
    // HW-57: a Monitored AP with DHCP off can unblock but not block (the table disables it too).
    if (!parentalChangeAllowed($monitoredDhcpOff, !r.blocked)) return;
    const res = await toggleBlockAt(r, ctx(), markBusy(r));
    if (res === 'done') notifyOtherScreens();
    busy = '';
    await load(true, true);
  }
  async function doWake(r: DeviceRow) {
    busy = r.mac;
    await wakeDevice(r);
    busy = '';
  }
  async function doKick(r: FleetDeviceRow) {
    if (!r.ifname) return;
    busy = r.mac;
    try {
      if (await kickDevice(r, data.gatewayIp)) await load(true, true);
    } finally {
      busy = '';
    }
  }
  function startRename(r: DeviceRow) {
    editing = r.mac;
    draftName = r.name === r.mac ? '' : r.name;
  }
  async function saveRename(r: DeviceRow) {
    busy = r.mac;
    try {
      if (await renameDeviceAt(r, draftName, ctx(), markBusy(r))) {
        editing = '';
        await saved();
      }
    } finally {
      busy = '';
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('devices.everythingOnYourNetworkGive', 'Everything on your network. Give a device a static IP, block its internet, disconnect it, or wake it up.')}</p>
  </div>
  {#if staticLeasePlace($meshMembership) === 'gateway'}
    <StaticOnGateway />
  {:else if staticLeasePlace($meshMembership) === 'here' && !$session.readOnly}
    <button class="btn primary" onclick={() => (showAdd = true)}>{tr('devices.addStaticDevice', '+ Add static device')}</button>
  {/if}
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12">
      <div class="skel u-h-36"></div>
      <div class="skel u-h-36"></div>
      <div class="skel u-h-36"></div>
    </div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b u-text-center u-p-40">
      <p class="u-c-crit-text u-m-0-0-14">{error}</p>
      <button class="btn primary" onclick={() => void load()}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  <div class="seg" use:tabStrip role="tablist">
    {#each FILTERS as [id, lbl] (id)}
      <button class:active={filter === id} onclick={() => (filter = id)}>{lbl}</button>
    {/each}
  </div>

  <div class="panel">
    <div class="panel-h u-flex-wrap u-gap-10">
      <h2 class="dev-head-l">
        {tr('devices.connectedKnownDevices', 'Connected & known devices')}
        <span class="cnt-pill">
          {filtered.length}{#if filtered.length !== data.rows.length}
            / {data.rows.length}{/if}
        </span>
      </h2>
      <input
        class="tsearch dev-search"
        type="search"
        bind:value={query}
        placeholder={tr('devices.searchNameIpMacAp', 'Search name, IP, MAC, AP…')}
        aria-label={tr('devices.searchDevices', 'Search devices')}
      />
      <div class="dev-head-r">
        <AutoRefreshBadge intervalMs={FLEET_DEFAULT_POLL_MS} active={true} {refreshing} updatedAt={data.at} />
        <button class="btn sm" type="button" disabled={refreshing} onclick={() => load(true)}>
          <span class="spin-ic" class:spinning={refreshing}><Icon name="i-refresh" size={14} /></span> {tr('common.refresh', 'Refresh')}
        </button>
        <button
          class="btn sm ghost u-min-w-auto u-h-36 u-p-0-10"
          type="button"
          onclick={() => downloadText('flux-devices.csv', exportFleetDevicesCsv(filtered), 'text/csv')}
        >
          CSV
        </button>
        <button
          class="btn sm ghost u-min-w-auto u-h-36 u-p-0-10"
          type="button"
          onclick={() => downloadText('flux-devices.json', exportFleetDevicesJson(filtered), 'application/json')}
        >
          JSON
        </button>
      </div>
    </div>
    {#if data.unauthenticatedIps.length > 0 && !$session.readOnly}
      <div
        class="caution u-m-12-18-0 u-justify-space-between u-items-center u-flex-wrap u-gap-8"
      >
        <span>
          <b>{tr('devices.beaconNotSignedIn', '{count} beacon{v} not signed in:', { count: data.unauthenticatedIps.length, v: data.unauthenticatedIps.length === 1 ? '' : 's' })}</b> {tr('devices.signInToViewExact', 'Sign in to view exact per-AP clients, VLANs & live rates.')}
        </span>
        <button class="btn sm primary" type="button" onclick={() => (unlockModalOpen = true)}>
          {tr('devices.signInToAllBeacons', 'Sign in to all beacons')}
        </button>
      </div>
    {/if}
    <DeviceFilterBars
      showAp={data.beacons.length > 0 && filter !== 'offline'}
      showConn={filter !== 'offline' && connOpts.length > 1}
      {apOpts}
      {connOpts}
      {apFilters}
      {connFilters}
      onToggleAp={(id) => (apFilters = togglePill(apFilters, id))}
      onToggleConn={(id) => (connFilters = togglePill(connFilters, id))}
    />
    <DevicesTable
      rows={filtered}
      total={data.rows.length}
      limits={data.limits}
      {busy}
      bind:editing
      bind:draftName
      {apRoleCls}
      onDraftIp={setDraftIp}
      onReserve={(r) => void doReserve(r)}
      onUnreserve={(r) => (unreserveTarget = r)}
      onToggleBlock={(r) => void toggleBlock(r)}
      doWake={(r) => void doWake(r)}
      doKick={(r) => void doKick(r)}
      onStartRename={startRename}
      onSaveRename={(r) => void saveRename(r)}
    />
  </div>

  <DevicesDetails />
{/if}

<DevicesUnlockModal bind:open={unlockModalOpen} ips={data.unauthenticatedIps} onDone={() => load(true)} />

<DevicesAddModal
  bind:open={showAdd}
  onSaved={async () => {
    notifyOtherScreens();
    await load(true, true);
  }}
/>

<Modal
  open={!!unreserveTarget}
  title={unreserveTarget ? `Delete static IP for ${unreserveTarget.name}?` : tr('devices.deleteStaticIp', 'Delete static IP?')}
  message={unreserveTarget
    ? `Removes static DHCP reservation ${unreserveTarget.reservedIp} (${unreserveTarget.mac}) from /etc/config/dhcp. This device stays connected and will switch to a dynamic DHCP address on its next renewal.`
    : ''}
  confirmLabel={tr('common.deleteStaticIp', 'Delete static IP')}
  danger={true}
  busy={Boolean(unreserveTarget && busy === unreserveTarget.mac)}
  onCancel={() => (unreserveTarget = null)}
  onConfirm={confirmUnreserve}
/>

<style>
  /* Devices panel header: title left, search centred, auto-refresh · Refresh · exports right. */
  .dev-head-r {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  @media (max-width: 640px) {
    /* one row on a phone: badge · Refresh · CSV · JSON */
    .dev-head-r {
      gap: 6px;
    }
    .dev-head-r :global(.btn) {
      min-width: auto;
      padding: 0 11px;
    }
  }
  @media (min-width: 641px) {
    .dev-head-l,
    .dev-head-r {
      flex: 1 1 0;
    }
    .dev-head-r {
      justify-content: flex-end;
    }
    .dev-search {
      margin: 0;
    }
  }
</style>
