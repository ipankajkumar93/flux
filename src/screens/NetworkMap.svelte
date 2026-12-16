<script lang="ts" module>
  // Last good Overview data for this tab session: a revisit renders it instantly (no skeleton)
  // and refreshes in the background. Cleared on logout; ignored when older than SNAPSHOT_MAX_AGE_MS.
  import { registerLogoutHook as _registerLogoutHook } from '../lib/ubus';
  import type { OverviewSnapshot } from '../lib/overview';

  let overviewSnapshot: OverviewSnapshot | null = null;
  _registerLogoutHook(() => {
    overviewSnapshot = null;
  });
</script>

<script lang="ts">
  import { tr } from '../lib/i18n';
  // Overview: status cards, physical ports, live topology with a detail panel, connected devices.
  // This file loads and polls the data; src/components/overview/ renders it, src/lib/overview.ts holds the logic.
  import { onMount, onDestroy, untrack } from 'svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import OverviewStatusCards from '../components/overview/OverviewStatusCards.svelte';
  import OverviewSecurityHealth from '../components/overview/OverviewSecurityHealth.svelte';
  import OverviewSystemCard from '../components/overview/OverviewSystemCard.svelte';
  import OverviewPorts from '../components/overview/OverviewPorts.svelte';
  import OverviewTopology from '../components/overview/OverviewTopology.svelte';
  import OverviewDetail from '../components/overview/OverviewDetail.svelte';
  import OverviewDevices from '../components/overview/OverviewDevices.svelte';
  import {
    getBoard,
    getClients,
    isPrivateIp,
    cachedPublicIp,
    wifiDiag,
    type BoardInfo,
    type SysInfo,
    type WanStatus,
    type HardwareTelemetry
  } from '../lib/net';
  import type { Client } from '../lib/clients';
  import type { WifiRadio } from '../lib/wireless';
  import type { DnsCfg } from '../lib/lan';
  import { countDeviceControlFlags } from '../lib/devices';
  import type { LimitMaps } from '../lib/fleetControls';
  import { summarizeDowntime, type SpeedTestResult, type WanEvent } from '../lib/monitor';
  import { fetchOverview, loadLimitsFor, type OverviewData, type OverviewPrev } from '../lib/overviewLoad';
  import { collectFleetSnapshot, type FleetSnapshot } from '../lib/fleet';
  import { nodeNameOf } from '../lib/nodeNames';
  import { portActivity, sortPorts } from '../lib/portView';
  import { runDoctor, DOCTOR_CACHE_MS } from '../lib/doctor';
  import {
    EMPTY_TELEMETRY,
    FULL_NODE_SCAN_EVERY,
    SNAPSHOT_MAX_AGE_MS,
    TOPOLOGY_POLL_MS,
    activeDnsServers,
    clientLabelForMac,
    fleetView,
    mergeFleetClients
  } from '../lib/overview';
  import { pageMeta, go, deviceConfigTick } from '../lib/stores';
  import { toast } from '../lib/toast';

  let loading = $state(true);
  let refreshing = $state(false);
  let lightRefreshing = $state(false);
  let lastTopoUpdatedAt = $state(0);
  let error = $state('');
  let board = $state<BoardInfo | null>(null);
  let sys = $state<SysInfo | null>(null);
  let wan = $state<WanStatus | null>(null);
  let clients = $state<Client[]>([]);
  let limits = $state<LimitMaps>({ blockedByMac: {}, parentalByMac: {}, bwByMac: {} });
  let radios = $state<WifiRadio[]>([]);
  let dnsCfg = $state<DnsCfg | null>(null);
  let hw = $state<HardwareTelemetry>(EMPTY_TELEMETRY);
  let publicIp = $state<string | null>(null);
  let diag = $state('');
  let selected = $state('router');
  let wanEvents = $state<WanEvent[]>([]);
  let latestSpeedTest = $state<SpeedTestResult | null>(null);
  let lastFleetSnap = $state<FleetSnapshot | null>(null);
  let prevPortBytes: Record<string, number> = {};
  let portTrafficActive = $state<Record<string, boolean>>({});
  let portsView: { refreshVisible: () => void } | undefined = $state();
  let timer: ReturnType<typeof setInterval> | undefined;

  // Names come from the shared store (renames anywhere show at once); the rest from the snapshot.
  const fleet = $derived(fleetView(lastFleetSnap, $nodeNameOf));
  const apInfoFor = (mac: string) => fleet.apByMac[mac.toUpperCase()] || null;
  const labelForMac = (mac: string) => clientLabelForMac(clients, mac);
  const sortedPorts = $derived(sortPorts(hw.ports, wan?.device || ''));
  const flagSummary = $derived(countDeviceControlFlags(limits));
  const downtimeSummary = $derived(summarizeDowntime(wanEvents));
  const activeDns = $derived(activeDnsServers(dnsCfg, wan?.dns));

  function applyFleetSnap(snap: FleetSnapshot | null) {
    if (!snap) return;
    lastFleetSnap = snap; // `fleet` derives from it
    clients = mergeFleetClients(clients, snap);
  }

  const prevValues = (): OverviewPrev => ({ board, hw, radios, fleet: lastFleetSnap });

  function apply(d: OverviewData) {
    board = d.board;
    sys = d.sys;
    wan = d.wan;
    clients = d.clients;
    hw = d.hw;
    diag = wifiDiag;
    if (d.radios) radios = d.radios;
    if (d.limits) limits = d.limits;
    applyFleetSnap(d.fleet);
    if (d.dnsCfg) dnsCfg = d.dnsCfg;
    if (d.monitor) ({ events: wanEvents, latestSpeedTest } = d.monitor);
    const act = portActivity(d.hw.ports, prevPortBytes);
    prevPortBytes = act.totals;
    portTrafficActive = act.active;
    lastTopoUpdatedAt = Date.now();
  }

  async function refreshControlFlags() {
    const [c, lim, fleetSnap] = await Promise.all([
      getClients().catch(() => clients),
      loadLimitsFor(lastFleetSnap),
      collectFleetSnapshot().catch(() => lastFleetSnap)
    ]);
    clients = c;
    if (lim) limits = lim;
    applyFleetSnap(fleetSnap);
  }

  async function loadAll() {
    try {
      const d = await fetchOverview('initial', prevValues());
      apply(d);
      error = '';
      // Never contact a third-party service automatically; reuse an explicit lookup only.
      if (isPrivateIp(d.wan.ipv4)) publicIp = cachedPublicIp() ?? publicIp;
    } catch {
      error = tr('networkMap.couldNotReadStatusFrom', 'Could not read status from the router. Check the connection and try again.');
    } finally {
      loading = false;
    }
  }

  let lightPollCount = 0;
  /** Bumped by every full/manual refresh so an older poll result never overwrites a newer one. */
  let refreshSeq = 0;
  let mounted = false;

  async function refreshLight() {
    if (typeof document !== 'undefined' && document.hidden) return;
    // Single-flight: a beacon batch can outlast the poll interval; never overlap two polls.
    if (lightRefreshing || refreshing || !mounted) return;
    const seq = refreshSeq;
    lightPollCount++;
    const fullNodeScan = lightPollCount % FULL_NODE_SCAN_EVERY === 0;
    // Keep the visible node's port page live too (only that one: no polling of hidden pages).
    portsView?.refreshVisible();
    lightRefreshing = true;
    try {
      const d = await fetchOverview('poll', prevValues(), fullNodeScan);
      if (!mounted || seq !== refreshSeq) return; // left the page, or a newer refresh already applied
      apply(d);
    } catch {
      /* keep last good values */
    } finally {
      lightRefreshing = false;
    }
  }

  async function manualRefresh() {
    if (refreshing) return;
    refreshing = true;
    refreshSeq++;
    try {
      apply(await fetchOverview('manual', prevValues()));
    } catch {
      toast(tr('networkMap.couldNotRefreshTopology', 'Could not refresh topology'), 'error');
    } finally {
      refreshing = false;
    }
  }

  // Hydrate from the session snapshot so a revisit shows data immediately.
  function restore(sn: OverviewSnapshot) {
    ({ board, sys, wan, clients, radios, hw, dnsCfg, limits, wanEvents, latestSpeedTest, diag } = sn);
    applyFleetSnap(sn.fleet);
    lastTopoUpdatedAt = sn.at;
    loading = false;
  }
  if (overviewSnapshot && Date.now() - overviewSnapshot.at < SNAPSHOT_MAX_AGE_MS) restore(overviewSnapshot);
  $effect(() => {
    if (loading || error || !wan) return;
    overviewSnapshot = {
      at: lastTopoUpdatedAt || Date.now(),
      board,
      sys,
      wan,
      clients,
      radios,
      hw,
      dnsCfg,
      limits,
      wanEvents,
      latestSpeedTest,
      diag,
      fleet: lastFleetSnap
    };
  });

  let firstPollTimer: ReturnType<typeof setTimeout> | undefined;
  let seenTick = $deviceConfigTick;
  onMount(() => {
    mounted = true;
    seenTick = $deviceConfigTick;
    loadAll().then(() => {
      firstPollTimer = setTimeout(refreshLight, 1100);
      // Read-only checks; cached so revisiting Overview does not re-query the router. No
      // automatic third-party public-IP lookup from here (AGENTS.md §5).
      setTimeout(() => {
        if (mounted) void runDoctor(DOCTOR_CACHE_MS, { allowPublicIpLookup: false }).catch(() => {});
      }, 2500);
    });
    timer = setInterval(refreshLight, TOPOLOGY_POLL_MS);
  });
  onDestroy(() => {
    mounted = false;
    clearInterval(timer);
    if (firstPollTimer) clearTimeout(firstPollTimer);
  });

  // A device control changed elsewhere (drawer, Devices): re-read the board and the limit flags.
  $effect(() => {
    const tick = $deviceConfigTick;
    untrack(() => {
      if (!mounted || tick === seenTick) return;
      seenTick = tick;
      void Promise.all([
        getBoard()
          .then((b) => {
            board = b;
          })
          .catch(() => {}),
        refreshControlFlags().catch(() => {})
      ]);
    });
  });
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('networkMap.everythingAtAGlanceStatus', 'Everything at a glance — status cards, connected devices, physical ports, and live topology.')}</p>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    <button class="btn" onclick={() => go('speedlog')}>{tr('networkMap.speedUptime', 'Speed & Uptime')}</button>
    <button class="btn" onclick={() => go('wizard')}>{tr('networkMap.setupWizard', 'Setup Wizard')}</button>
    <button class="btn" onclick={() => go('diag')}>{tr('networkMap.diagnostics', 'Diagnostics')}</button>
  </div>
</div>

{#if loading}
  <div class="home-cards">
    {#each [1, 2, 3, 4, 5, 6] as n (n)}
      <div class="hcard">
        <div class="skel" style="height:24px;width:60%"></div>
        <div class="skel" style="height:16px"></div>
      </div>
    {/each}
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b" style="text-align:center;padding:40px">
      <p style="color:var(--crit-text);margin:0 0 14px">{error}</p>
      <button
        class="btn primary"
        onclick={() => {
          loading = true;
          void loadAll();
        }}
      >
        {tr('common.retry', 'Retry')}
      </button>
    </div>
  </div>
{:else}
  <div class="home-cards">
    <OverviewStatusCards
      {wan}
      {publicIp}
      outageCount={downtimeSummary.outageCount}
      {radios}
      {clients}
      restrictedDevices={flagSummary.restrictedDevices}
      {latestSpeedTest}
    />
    <OverviewSecurityHealth {hw} {flagSummary} />
    <OverviewSystemCard {sys} {board} {hw} />
  </div>

  {#if sortedPorts.length || fleet.portPages.length > 1}
    <OverviewPorts
      bind:this={portsView}
      portPages={fleet.portPages}
      {sortedPorts}
      wanDevice={wan?.device || ''}
      {portTrafficActive}
      {labelForMac}
    />
  {/if}

  <div class="grid map-grid">
    <OverviewTopology
      {clients}
      fleetBeacons={fleet.beacons}
      routerModel={board?.model ?? 'Router'}
      bind:selected
      {refreshing}
      {lightRefreshing}
      updatedAt={lastTopoUpdatedAt}
      onRefresh={manualRefresh}
    />
    <OverviewDetail
      {selected}
      {board}
      {sys}
      {wan}
      {clients}
      fleetBeacons={fleet.beacons}
      {limits}
      {activeDns}
      {diag}
      gatewayApLabel={fleet.gatewayApLabel}
      {apInfoFor}
      bind:publicIp
    />
  </div>

  <OverviewDevices
    {clients}
    {limits}
    gatewayApLabel={fleet.gatewayApLabel}
    gatewayIp={fleet.gatewayIp}
    {apInfoFor}
    apRoleCls={fleet.roleCls}
  />

  <LuciMap
    maxWidth="none"
    rows={[
      {
        what: 'Router overview, hardware port status, WAN status, radios & connected devices',
        luci: 'Status → Overview (edit via Network → Interfaces / Wireless / Switch)'
      }
    ]}
  />
{/if}
