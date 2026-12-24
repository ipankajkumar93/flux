<script lang="ts" module>
  // Last good device list for this tab session: a revisit renders it instantly and refreshes in
  // the background (silent load). Cleared on logout; ignored when older than 5 minutes.
  import { registerLogoutHook as _registerLogoutHook } from '../lib/ubus';
  import type { FleetBeaconNode, FleetDeviceRow } from '../lib/fleet';
  import type { WifiRadio } from '../lib/wireless';
  import type { LimitLookups } from '../lib/devicesView';

  interface DevicesSnapshot extends LimitLookups {
    at: number;
    rows: FleetDeviceRow[];
    beacons: FleetBeaconNode[];
    gatewayIp: string;
    selfLabel: string;
    meshRole: string;
    meshMode: string;
    controllerIp: string;
    controllerLabel: string;
    unauthenticatedIps: string[];
    radios: WifiRadio[];
  }
  let devicesSnapshot: DevicesSnapshot | null = null;
  _registerLogoutHook(() => {
    devicesSnapshot = null;
  });
  const SNAPSHOT_MAX_AGE_MS = 5 * 60_000;
  function saveDevicesSnapshot(data: DevicesSnapshot) {
    devicesSnapshot = data;
  }
  function readDevicesSnapshot(): DevicesSnapshot | null {
    return devicesSnapshot && Date.now() - devicesSnapshot.at < SNAPSHOT_MAX_AGE_MS ? devicesSnapshot : null;
  }
</script>

<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  // Devices: every device on the network with static IP, block, kick and wake. This file loads and
  // polls the list; src/components/devices/ renders it, src/lib/devicesView.ts holds the filters.
  import { OPENWRT_LAN_IP } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy, untrack } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import DeviceFilterBars from '../components/devices/DeviceFilterBars.svelte';
  import DevicesTable from '../components/devices/DevicesTable.svelte';
  import DevicesUnlockModal from '../components/devices/DevicesUnlockModal.svelte';
  import DevicesAddModal from '../components/devices/DevicesAddModal.svelte';
  import StaticOnGateway from '../components/StaticOnGateway.svelte';
  import { meshMembership, monitoredDhcpOff, parentalChangeAllowed, staticLeasePlace } from '../lib/meshMembership';
  import { loadWireless } from '../lib/wireless';
  import type { DeviceRow } from '../lib/devices';
  import {
    apRoleClass,
    collectFleetSnapshot,
    exportFleetDevicesCsv,
    exportFleetDevicesJson,
    FLEET_DEFAULT_POLL_MS,
    formatSelfRouterLabel
  } from '../lib/fleet';
  import { limitMaps, loadFleetControls, withNodeReservations, type FleetControls } from '../lib/fleetControls';
  import { beaconAuthStates } from '../lib/beaconSession';
  import { deviceConfigTick, bumpDeviceConfig, pendingDevicesApFilter, session } from '../lib/stores';
  import { nodeNameOf } from '../lib/nodeNames';
  import {
    FILTERS,
    apOptions,
    applicableWifiBands,
    connOptions,
    filterDevices,
    keepDraftIps,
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

  let rows = $state<FleetDeviceRow[]>([]);
  let beacons = $state<FleetBeaconNode[]>([]);
  let gatewayIp = $state(OPENWRT_LAN_IP);
  let selfLabel = $state('Gateway');
  let meshRole = $state('standalone');
  let meshMode = $state('');
  let controllerIp = $state('');
  let controllerLabel = $state('');
  let unauthenticatedIps = $state<string[]>([]);
  let radios = $state<WifiRadio[]>([]);
  let limits = $state<LimitLookups>({ parentalByMac: {}, bwByMac: {} });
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
  let lastUpdatedAt = $state(0);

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
      const [snap, rads] = await Promise.all([collectFleetSnapshot(), loadWireless().catch(() => [] as WifiRadio[])]);
      // Limits live on whichever router forwards each device (lib/controlPlacement.ts): read them all.
      controls = await loadFleetControls(snap.gatewayIp, snap.beacons).catch(() => controls);
      if (seq !== loadSeq) return;
      const maps = limitMaps(controls);
      // Devices a Monitored AP routes take their static IP + name from that AP's DHCP.
      const fresh = withNodeReservations(snap.devices, controls, snap.gatewayIp).map((d) => ({
        ...d,
        blocked: Boolean(maps.blockedByMac[d.mac.toUpperCase()])
      }));
      rows = keepDraftIps(fresh, rows, force);
      beacons = snap.beacons;
      gatewayIp = snap.gatewayIp;
      selfLabel = snap.selfLabel;
      meshRole = snap.meshRole;
      meshMode = snap.meshMode;
      controllerIp = snap.controllerIp;
      controllerLabel = snap.controllerLabel;
      unauthenticatedIps = snap.unauthenticatedIps;
      radios = rads;
      limits = { parentalByMac: maps.parentalByMac, bwByMac: maps.bwByMac };
      lastUpdatedAt = Date.now();
      error = '';
      saveDevicesSnapshot({
        at: lastUpdatedAt,
        rows: $state.snapshot(rows),
        beacons,
        gatewayIp,
        selfLabel,
        meshRole,
        meshMode,
        controllerIp,
        controllerLabel,
        unauthenticatedIps,
        radios,
        ...limits
      });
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

  function restore(sn: DevicesSnapshot) {
    rows = sn.rows;
    beacons = sn.beacons;
    gatewayIp = sn.gatewayIp;
    selfLabel = sn.selfLabel;
    meshRole = sn.meshRole;
    meshMode = sn.meshMode;
    controllerIp = sn.controllerIp;
    controllerLabel = sn.controllerLabel;
    unauthenticatedIps = sn.unauthenticatedIps;
    radios = sn.radios;
    limits = { parentalByMac: sn.parentalByMac, bwByMac: sn.bwByMac };
    lastUpdatedAt = sn.at;
  }

  let mounted = false;
  let seenTick = $deviceConfigTick;
  onMount(() => {
    mounted = true;
    seenTick = $deviceConfigTick;
    // Instant revisit: render the session snapshot, then refresh silently.
    const sn = readDevicesSnapshot();
    if (sn) {
      restore(sn);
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
  const selfName = $derived($nodeNameOf(gatewayIp, ''));
  const liveSelfLabel = $derived(selfName ? formatSelfRouterLabel(selfName, meshRole) : selfLabel);
  const namedRows = $derived(
    rows.map((r) =>
      !r.apIp || !r.online ? r : { ...r, apName: r.apIp === gatewayIp ? liveSelfLabel : $nodeNameOf(r.apIp, r.apName) }
    )
  );
  const statusRows = $derived(statusFilter(namedRows, filter, limits));
  const connOpts = $derived(connOptions(statusRows, applicableWifiBands(radios, rows)));
  const apOpts = $derived(
    apOptions(statusRows, {
      gatewayIp,
      selfLabel: liveSelfLabel,
      meshRole,
      meshMode,
      controllerIp,
      controllerLabel,
      beacons,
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
    return apRoleClass(beacons, ip, { ip: gatewayIp, role: meshRole, mode: meshMode, controllerIp });
  }

  function downloadText(filename: string, content: string, mime: string) {
    if (typeof document === 'undefined') return;
    const a = document.createElement('a');
    a.href = `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
    a.download = filename;
    document.body.appendChild?.(a);
    a.click();
    a.remove?.();
  }

  function notifyOtherScreens() {
    seenTick = $deviceConfigTick + 1;
    bumpDeviceConfig();
  }

  const ctx = (): DeviceCtx => ({
    controls,
    gatewayIp,
    gateCtx: { nodes: beacons, auth: $beaconAuthStates, nameOf: $nodeNameOf }
  });
  const markBusy = (r: DeviceRow) => () => (busy = r.mac);

  function setDraftIp(mac: string, value: string) {
    const row = rows.find((x) => x.mac === mac);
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
      if (await kickDevice(r, gatewayIp)) await load(true, true);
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
    <div class="panel-b" style="display:grid;gap:12px">
      <div class="skel" style="height:36px"></div>
      <div class="skel" style="height:36px"></div>
      <div class="skel" style="height:36px"></div>
    </div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b" style="text-align:center;padding:40px">
      <p style="color:var(--crit-text);margin:0 0 14px">{error}</p>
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
    <div class="panel-h" style="flex-wrap:wrap;gap:10px">
      <h2 class="dev-head-l">
        {tr('devices.connectedKnownDevices', 'Connected & known devices')}
        <span class="cnt-pill">
          {filtered.length}{#if filtered.length !== rows.length}
            / {rows.length}{/if}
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
        <AutoRefreshBadge intervalMs={FLEET_DEFAULT_POLL_MS} active={true} {refreshing} updatedAt={lastUpdatedAt} />
        <button class="btn sm" type="button" disabled={refreshing} onclick={() => load(true)}>
          <span class="spin-ic" class:spinning={refreshing}><Icon name="i-refresh" size={14} /></span> {tr('common.refresh', 'Refresh')}
        </button>
        <button
          class="btn sm ghost"
          type="button"
          style="min-width:auto;height:36px;padding:0 10px"
          onclick={() => downloadText('flux-devices.csv', exportFleetDevicesCsv(filtered), 'text/csv')}
        >
          CSV
        </button>
        <button
          class="btn sm ghost"
          type="button"
          style="min-width:auto;height:36px;padding:0 10px"
          onclick={() => downloadText('flux-devices.json', exportFleetDevicesJson(filtered), 'application/json')}
        >
          JSON
        </button>
      </div>
    </div>
    {#if unauthenticatedIps.length > 0 && !$session.readOnly}
      <div
        class="caution"
        style="margin:12px 18px 0;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"
      >
        <span>
          <b>{tr('devices.beaconNotSignedIn', '{count} beacon{v} not signed in:', { count: unauthenticatedIps.length, v: unauthenticatedIps.length === 1 ? '' : 's' })}</b> {tr('devices.signInToViewExact', 'Sign in to view exact per-AP clients, VLANs & live rates.')}
        </span>
        <button class="btn sm primary" type="button" onclick={() => (unlockModalOpen = true)}>
          {tr('devices.signInToAllBeacons', 'Sign in to all beacons')}
        </button>
      </div>
    {/if}
    <DeviceFilterBars
      showAp={beacons.length > 0 && filter !== 'offline'}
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
      total={rows.length}
      {limits}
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

  <details class="adv" style="max-width:900px">
    <summary>{tr('common.advancedDetails', 'Advanced details')}</summary>
    <div class="advb">
      <b>{tr('devices.discovery', 'Discovery')}</b> {tr('devices.merges', 'merges')} <span class="mono">luci-rpc.getHostHints</span>, <span class="mono">{tr('devices.getdhcpleases', 'getDHCPLeases')}</span>,
      <span class="mono">/proc/net/arp</span>{tr('devices.and', ', and')} <span class="mono">{tr('devices.hostapd', 'hostapd.*')}</span>.
      <b>{tr('common.staticIp', 'Static IP')}</b> {tr('devices.writesA', 'writes a')} <span class="mono">{tr('devices.configHost', 'config host')}</span> {tr('devices.entryIn', 'entry in')}
      <span class="mono">/etc/config/dhcp</span>.
      <b>{tr('devices.blockInternet', 'Block internet')}</b> {tr('devices.writesA', 'writes a')} <span class="mono">{tr('devices.configRule', 'config rule')}</span> {tr('common.in', 'in')}
      <span class="mono">/etc/config/firewall</span>
      (<span class="mono">{tr('devices.srcLanDestWan', 'src lan → dest wan')}</span>, <span class="mono">src_mac</span>,
      <span class="mono">REJECT</span>).
      <b>{tr('common.kick', 'Kick')}</b> {tr('devices.calls', 'calls')} <span class="mono">{tr('devices.hostapdIfnameDelClient', 'hostapd.<ifname> del_client')}</span>.
      <b>{tr('common.wake', 'Wake')}</b> {tr('devices.runs', 'runs')} <span class="mono">{tr('devices.etherwake', 'etherwake')}</span>.
    </div>
  </details>
  <LuciMap
    maxWidth="900px"
    rows={[
      {
        what: 'Rename device or reserve / remove Static IP lease',
        luci: 'Network → DHCP → Leases',
        config: '/etc/config/dhcp'
      },
      {
        what: 'Block or unblock device internet access',
        luci: 'Network → Firewall → Traffic Rules',
        config: '/etc/config/firewall'
      },
      {
        what: 'Connected clients & signal stats',
        luci: 'Status → Overview → Associated Stations / Active DHCPv4 Leases'
      }
    ]}
  />
{/if}

<DevicesUnlockModal bind:open={unlockModalOpen} ips={unauthenticatedIps} onDone={() => load(true)} />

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
