<script lang="ts" context="module">
  // Last good Overview data for this tab session: a revisit renders it instantly (no skeleton)
  // and refreshes in the background. Cleared on logout; ignored when older than 5 minutes.
  import { registerLogoutHook as _registerLogoutHook } from '../lib/ubus';

  let overviewSnapshot: Record<string, any> | null = null;
  _registerLogoutHook(() => { overviewSnapshot = null; });
  const SNAPSHOT_MAX_AGE_MS = 5 * 60_000;
  /** Topology poll period, shared by the timer and its <AutoRefreshBadge> countdown. */
  const TOPOLOGY_POLL_MS = 5000;
</script>

<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import WanSpeedGraph, { WAN_SAMPLE_MS } from '../components/WanSpeedGraph.svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    getBoard, getSysInfo, getWan, getClients, getHardwareTelemetry,
    formatUptime, formatBytes, formatPortSpeed, isPrivateIp, getPublicIp, cachedPublicIp, wifiDiag, bandName, bandStroke, bandClass,
    type BoardInfo, type SysInfo, type WanStatus, type Client, type Band, type HardwareTelemetry
  } from '../lib/net';
  import { loadWireless, type WifiRadio } from '../lib/wireless';
  import { loadDnsAndRecords, type DnsCfg } from '../lib/lan';
  import { getDeviceStatusBadges, countDeviceControlFlags } from '../lib/devices';
  import type { ParentalRule } from '../lib/parental';
  import type { BandwidthLimit } from '../lib/bandwidth';
  import { loadLimitMaps, type LimitMaps } from '../lib/fleetControls';
  import { normEvent, normSpeed, summarizeDowntime, type SpeedTestResult, type WanEvent } from '../lib/monitor';
  import { MonitorStatus, callChecked } from '../lib/schemas';
  import { apRoleClass, collectFleetSnapshot, formatSelfRouterLabel, type FleetBeaconNode } from '../lib/fleet';
  import { nodeNameOf } from '../lib/nodeNames';
  import { fleetAuditState } from '../lib/audit';
  import PortRack from '../components/PortRack.svelte';
  import { portActivity, sortPorts } from '../lib/portView';
  import { beaconAuthStates, getBeaconClient } from '../lib/beaconSession';
  import { signInNodeOrOpenManage } from '../lib/nodeSignIn';
  import { fly } from 'svelte/transition';
  import { doctorState, runDoctor, issueCounts, DOCTOR_CACHE_MS } from '../lib/doctor';
  import { formatSubnetRange } from '../lib/validate';
  import { go, inspectedDeviceMac, deviceConfigTick, pendingDevicesApFilter, pendingManageBeaconIp } from '../lib/stores';
  import { toast } from '../lib/toast';

  let loading = true;
  let refreshing = false;
  let lightRefreshing = false;
  let lastTopoUpdatedAt = 0;
  let error = '';
  let board: BoardInfo | null = null;
  let sys: SysInfo | null = null;
  let wan: WanStatus | null = null;
  let clients: Client[] = [];
  let blockedByMac: Record<string, boolean> = {};
  let parentalByMac: Record<string, ParentalRule> = {};
  let bwByMac: Record<string, BandwidthLimit> = {};
  let radios: WifiRadio[] = [];
  let dnsCfg: DnsCfg | null = null;
  let hw: HardwareTelemetry = { ports: [], conntrackCount: null, conntrackMax: null, tempC: null };
  let publicIp: string | null = null;
  let publicIpBusy = false;
  async function lookupPublicIp() {
    publicIpBusy = true;
    try { publicIp = await getPublicIp(); } finally { publicIpBusy = false; }
  }
  let diag = '';
  let selected: string = 'router';
  let expandedBand: Band | 'beacons' | null = null;
  let query = '';
  let timer: ReturnType<typeof setInterval> | undefined;

  let wanDownMbps: number | null = null;
  let wanUpMbps: number | null = null;
  let wanRateAt = 0;
  let prevPortBytes: Record<string, number> = {};
  let portTrafficActive: Record<string, boolean> = {};
  let wanEvents: WanEvent[] = [];
  let latestSpeedTest: SpeedTestResult | null = null;
  type ApInfo = { apName: string; apIp: string; vlanId: string; portLabel: string; linkSpeedMbps: number | null };
  let lastFleetSnap: Awaited<ReturnType<typeof collectFleetSnapshot>> | null = null;
  // Names come from the shared store (renames anywhere show at once); the rest from the snapshot.
  $: fleetBeacons = (lastFleetSnap?.beacons ?? []).map((b) => ({ ...b, name: $nodeNameOf(b.ip, b.name) })) as FleetBeaconNode[];
  $: gatewayApLabel = lastFleetSnap
    ? ($nodeNameOf(lastFleetSnap.gatewayIp, '') ? formatSelfRouterLabel($nodeNameOf(lastFleetSnap.gatewayIp, ''), lastFleetSnap.meshRole) : lastFleetSnap.selfLabel)
    : 'Gateway';
  $: fleetApByMac = Object.fromEntries((lastFleetSnap?.devices ?? []).map((d): [string, ApInfo] => {
    const apIp = d.apIp || lastFleetSnap!.gatewayIp;
    const apName = !d.online ? d.apName : apIp === lastFleetSnap!.gatewayIp ? gatewayApLabel : $nodeNameOf(apIp, d.apName);
    return [d.mac.toUpperCase(), { apName: apName || gatewayApLabel, apIp, vlanId: d.vlanId || '—', portLabel: d.portLabel || '', linkSpeedMbps: d.linkSpeedMbps ?? null }];
  }));

  function apRoleCls(ip: string): string {
    return apRoleClass(fleetBeacons, ip, {
      ...(lastFleetSnap?.gatewayIp !== undefined ? { ip: lastFleetSnap.gatewayIp } : {}),
      ...(lastFleetSnap?.meshRole !== undefined ? { role: lastFleetSnap.meshRole } : {}),
      ...(lastFleetSnap?.meshMode !== undefined ? { mode: lastFleetSnap.meshMode } : {}),
      ...(lastFleetSnap?.controllerIp !== undefined ? { controllerIp: lastFleetSnap.controllerIp } : {})
    });
  }

  function applyFleetSnap(snap: Awaited<ReturnType<typeof collectFleetSnapshot>> | null) {
    if (!snap) return;
    lastFleetSnap = snap; // fleetBeacons / gatewayApLabel / fleetApByMac derive from it reactively
    if (snap.meshRole === 'agent') {
      clients = snap.devices
        .filter((d) => d.online && d.apIp === snap.gatewayIp)
        .map((d) => ({
          id: d.mac.toUpperCase(),
          mac: d.mac.toUpperCase(),
          name: d.name,
          ip: d.ip,
          band: d.band,
          signal: d.signal,
          signalDbm: d.signalDbm,
          ifname: d.ifname,
          kind: d.kind
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return;
    }
    // Merge any Tier-2 beacon-discovered online client absent from Gateway's ARP list and sort cleanly so nodes mix naturally
    const known = new Set(clients.map((c) => c.mac.toUpperCase()));
    const merged = [...clients];
    for (const d of snap.devices) {
      const m = d.mac.toUpperCase();
      if (!d.online || known.has(m)) continue;
      known.add(m);
      merged.push({
        id: m,
        mac: m,
        name: d.name,
        ip: d.ip,
        band: d.band,
        signal: d.signal,
        signalDbm: d.signalDbm,
        ifname: d.ifname,
        kind: d.kind
      });
    }
    merged.sort((a, b) => a.name.localeCompare(b.name));
    clients = merged;
  }

  function updatePortActivity(nextPorts: HardwareTelemetry['ports']) {
    const r = portActivity(nextPorts, prevPortBytes);
    prevPortBytes = r.totals;
    portTrafficActive = r.active;
  }

  /** Compact age of a speed-test result (`ts` is epoch seconds). */
  function speedTestAgo(ts: number): string {
    if (!Number.isFinite(ts) || ts <= 0) return '';
    const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }

  $: sortedPorts = sortPorts(hw.ports, wan?.device || '');

  // ---- Physical Ports pager: page 0 is always this router, then each Adopted / Monitored AP. ----
  type PortPage = { ip: string; name: string; cls: string; self: boolean };
  type NodePorts = { state: 'loading' | 'locked' | 'ok' | 'error'; ports: HardwareTelemetry['ports']; active: Record<string, boolean>; totals: Record<string, number> };
  let portPageIdx = 0;
  let portDir = 1;
  let nodePorts: Record<string, NodePorts> = {};
  $: portPages = [
    { ip: lastFleetSnap?.gatewayIp || '', name: gatewayApLabel, cls: apRoleCls(lastFleetSnap?.gatewayIp || 'gateway'), self: true },
    ...fleetBeacons.filter((b) => b.ip).map((b) => ({ ip: b.ip, name: b.name || b.ip, cls: apRoleCls(b.ip), self: false }))
  ] as PortPage[];
  $: if (portPageIdx >= portPages.length) portPageIdx = 0;
  $: portPage = portPages[portPageIdx] ?? portPages[0];

  function stepPortPage(dir: 1 | -1) {
    if (portPages.length < 2) return;
    portDir = dir;
    portPageIdx = (portPageIdx + dir + portPages.length) % portPages.length; // wraps both ways
  }

  /** Load the visible node's ports through its own signed-in session (never with Gateway rights). */
  async function loadNodePorts(ip: string, authenticated: boolean) {
    if (!ip) return;
    const prev = nodePorts[ip];
    if (!authenticated) {
      nodePorts = { ...nodePorts, [ip]: { state: 'locked', ports: [], active: {}, totals: {} } };
      return;
    }
    if (!prev || prev.state !== 'ok') nodePorts = { ...nodePorts, [ip]: { state: 'loading', ports: [], active: {}, totals: {} } };
    try {
      const t = await getHardwareTelemetry(getBeaconClient(ip));
      const act = portActivity(t.ports, prev?.totals ?? {});
      nodePorts = { ...nodePorts, [ip]: { state: 'ok', ports: sortPorts(t.ports), active: act.active, totals: act.totals } };
    } catch {
      nodePorts = { ...nodePorts, [ip]: { state: prev?.state === 'ok' ? 'ok' : 'error', ports: prev?.ports ?? [], active: {}, totals: prev?.totals ?? {} } };
    }
  }
  async function signInNode(ip: string) {
    if (await signInNodeOrOpenManage(ip)) await loadNodePorts(ip, true);
  }
  // Load when a node page becomes visible or its sign-in state changes; refreshLight keeps it fresh.
  $: if (portPage && !portPage.self) void loadNodePorts(portPage.ip, Boolean($beaconAuthStates[portPage.ip]?.authenticated));

  function clientLabelForMac(mac: string): string {
    const c = clients.find((x) => x.mac === mac);
    if (!c) return mac;
    const label = c.name && c.name !== c.ip && c.name !== mac ? `${c.name} (${c.ip})` : c.ip;
    return label ? `${mac} · ${label}` : mac;
  }

  function meterTone(pct: number | null | undefined): string {
    if (pct == null) return 'ok';
    if (pct >= 90) return 'crit';
    if (pct >= 75) return 'warn';
    return 'ok';
  }

  function onSecurityClick(e: MouseEvent) {
    if (e.target instanceof Element && e.target.closest('.help')) return;
    go('firewall');
  }

  function onSecurityKeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target instanceof Element && e.target.closest('.help')) return;
    e.preventDefault();
    go('firewall');
  }

  /** Limits from every router (a Monitored AP keeps those for devices it routes); last good on error. */
  function loadLimits(): Promise<LimitMaps | null> {
    return loadLimitMaps(lastFleetSnap?.gatewayIp ?? '', lastFleetSnap?.beacons ?? []).catch(() => null);
  }
  function applyLimits(l: LimitMaps | null) {
    if (!l) return;
    ({ blockedByMac, parentalByMac, bwByMac } = l);
  }

  async function refreshControlFlags() {
    try {
      const [c, lim, fleetSnap] = await Promise.all([
        getClients().catch(() => clients),
        loadLimits(),
        collectFleetSnapshot().catch(() => lastFleetSnap)
      ]);
      clients = c;
      applyLimits(lim);
      applyFleetSnap(fleetSnap);
    } catch { /* ignore */ }
  }

  async function loadAll() {
    try {
      const [b, s, w, c, r, h, dnsRes, lim, monSt, fleetSnap] = await Promise.all([
        getBoard(),
        getSysInfo(),
        getWan(),
        getClients(),
        loadWireless().catch(() => [] as WifiRadio[]),
        getHardwareTelemetry().catch(() => ({ ports: [], conntrackCount: null, conntrackMax: null, tempC: null })),
        loadDnsAndRecords().catch(() => null),
        loadLimits(),
        callChecked(MonitorStatus, 'flux.monitor', 'status', {}, { retries: 0 }).catch(() => null),
        collectFleetSnapshot().catch(() => null)
      ]);
      board = b; sys = s; wan = w; clients = c; radios = r; hw = h; diag = wifiDiag;
      applyLimits(lim);
      applyFleetSnap(fleetSnap);
      if (monSt?.available) {
        wanEvents = monSt.events.map(normEvent).filter((x): x is WanEvent => x !== null);
        latestSpeedTest = monSt.results.length ? normSpeed(monSt.results[0]) : null;
      }
      if (dnsRes) dnsCfg = dnsRes.dns;
      updatePortActivity(h.ports);
      lastTopoUpdatedAt = Date.now();
      error = '';
      // Never contact a third-party service automatically; reuse an explicit lookup only.
      if (isPrivateIp(w.ipv4)) publicIp = cachedPublicIp() ?? publicIp;
    } catch {
      error = 'Could not read status from the router. Check the connection and try again.';
    } finally {
      loading = false;
    }
  }

  let lightPollCount = 0;

  /** Bumped by every full/manual refresh so an older poll result never overwrites a newer one. */
  let refreshSeq = 0;

  async function refreshLight() {
    if (typeof document !== 'undefined' && document.hidden) return;
    // Single-flight: a beacon batch can outlast the poll interval; never overlap two polls.
    if (lightRefreshing || refreshing || !mounted) return;
    const seq = refreshSeq;
    lightPollCount++;
    const fullNodeScan = lightPollCount % 12 === 0;
    // Keep the visible node's port page live too (only that one: no polling of hidden pages).
    if (portPage && !portPage.self) void loadNodePorts(portPage.ip, Boolean($beaconAuthStates[portPage.ip]?.authenticated));
    lightRefreshing = true;
    try {
      const [b, s, w, c, h, dnsRes, lim, fleetSnap] = await Promise.all([
        fullNodeScan ? getBoard().catch(() => board) : Promise.resolve(board),
        getSysInfo(),
        getWan(),
        getClients(),
        getHardwareTelemetry().catch(() => hw),
        loadDnsAndRecords().catch(() => null),
        loadLimits(),
        collectFleetSnapshot({ refreshNodes: fullNodeScan }).catch(() => lastFleetSnap)
      ]);
      if (!mounted || seq !== refreshSeq) return; // left the page, or a newer refresh already applied
      board = b; sys = s; wan = w; clients = c; hw = h; diag = wifiDiag;
      applyLimits(lim);
      applyFleetSnap(fleetSnap);
      if (dnsRes) dnsCfg = dnsRes.dns;
      updatePortActivity(h.ports);
      lastTopoUpdatedAt = Date.now();
    } catch { /* keep last good values */ }
    finally { lightRefreshing = false; }
  }

  async function manualRefresh() {
    if (refreshing) return;
    refreshing = true;
    refreshSeq++;
    try {
      const [b, s, w, c, r, h, dnsRes, lim, fleetSnap] = await Promise.all([
        getBoard().catch(() => board),
        getSysInfo(),
        getWan(),
        getClients(),
        loadWireless().catch(() => radios),
        getHardwareTelemetry().catch(() => hw),
        loadDnsAndRecords().catch(() => null),
        loadLimits(),
        collectFleetSnapshot({ refreshNodes: true }).catch(() => null)
      ]);
      board = b; sys = s; wan = w; clients = c; radios = r; hw = h; diag = wifiDiag;
      applyLimits(lim);
      applyFleetSnap(fleetSnap);
      if (dnsRes) dnsCfg = dnsRes.dns;
      updatePortActivity(h.ports);
      lastTopoUpdatedAt = Date.now();
      if (expandedBand && expandedBand !== 'beacons' && !clients.some((x) => x.band === expandedBand)) expandedBand = null;
    } catch {
      toast('Could not refresh topology', 'error');
    } finally {
      refreshing = false;
    }
  }

  // Hydrate from the session snapshot so a revisit shows data immediately.
  if (overviewSnapshot && Date.now() - overviewSnapshot.at < SNAPSHOT_MAX_AGE_MS) {
    const sn = overviewSnapshot;
    board = sn.board; sys = sn.sys; wan = sn.wan; clients = sn.clients; radios = sn.radios; hw = sn.hw;
    dnsCfg = sn.dnsCfg; blockedByMac = sn.blockedByMac; parentalByMac = sn.parentalByMac; bwByMac = sn.bwByMac;
    wanEvents = sn.wanEvents; latestSpeedTest = sn.latestSpeedTest; diag = sn.diag;
    applyFleetSnap(sn.fleet);
    lastTopoUpdatedAt = sn.at;
    loading = false;
  }
  function saveSnapshot(data: Record<string, any>) {
    overviewSnapshot = data;
  }
  $: if (!loading && !error && wan) {
    saveSnapshot({
      at: lastTopoUpdatedAt || Date.now(), board, sys, wan, clients, radios, hw, dnsCfg, blockedByMac,
      parentalByMac, bwByMac, wanEvents, latestSpeedTest, diag, fleet: lastFleetSnap
    });
  }

  let mounted = false;
  let firstPollTimer: ReturnType<typeof setTimeout> | undefined;
  let seenTick = $deviceConfigTick;
  onMount(() => {
    mounted = true;
    seenTick = $deviceConfigTick;
    loadAll().then(() => {
      firstPollTimer = setTimeout(refreshLight, 1100);
      // Read-only checks; cached so revisiting Overview does not re-query the router. No
      // automatic third-party public-IP lookup from here (AGENTS.md §5).
      setTimeout(() => { if (mounted) void runDoctor(DOCTOR_CACHE_MS, { allowPublicIpLookup: false }).catch(() => {}); }, 2500);
    });
    timer = setInterval(refreshLight, TOPOLOGY_POLL_MS);
  });
  // Router wall clock: ticks locally from the last `system info` offset, no extra ubus calls.
  let nowMs = Date.now();
  const clockTimer = setInterval(() => { nowMs = Date.now(); }, 1000);
  onDestroy(() => { mounted = false; clearInterval(timer); if (firstPollTimer) clearTimeout(firstPollTimer); clearInterval(clockTimer); });
  // localtime already includes the router's UTC offset, so format it as UTC to get router-local time.
  $: routerClock = sys?.routerClockOffsetSec != null ? new Date(nowMs + sys.routerClockOffsetSec * 1000) : null;
  $: routerTimeText = routerClock ? routerClock.toLocaleTimeString([], { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' }) : '';
  $: routerDateText = routerClock ? routerClock.toLocaleDateString([], { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }) : '';

  $: if (mounted && $deviceConfigTick !== seenTick) {
    seenTick = $deviceConfigTick;
    void Promise.all([getBoard().then((b) => { board = b; }).catch(() => {}), refreshControlFlags()]);
  }

  // ---- topology geometry ----
  const VW = 800, RX = 400, Y = 355;
  const BAND_ORDER: Band[] = ['5', '24', '6', 'wired', '?'];
  const HUB_SPREAD = 660, DEV_SPREAD = 680, DEV_PER_ROW = 8;

  $: groups = BAND_ORDER
    .map((band) => ({ band, items: clients.filter((c) => c.band === band) }))
    .filter((g) => g.items.length > 0);
  $: topoHubs = [
    ...groups.map((g) => ({
      kind: 'band' as const,
      key: g.band as Band | 'beacons',
      label: bandName[g.band],
      color: bandStroke[g.band],
      count: g.items.length
    })),
    ...(fleetBeacons.length
      ? [{ kind: 'beacons' as const, key: 'beacons' as Band | 'beacons', label: 'Beacons', color: 'var(--band-beacon)', count: fleetBeacons.length }]
      : [])
  ];
  $: if (expandedBand && expandedBand !== 'beacons' && !groups.some((g) => g.band === expandedBand)) expandedBand = null;
  $: if (expandedBand === 'beacons' && !fleetBeacons.length) expandedBand = null;
  $: expandedItems = expandedBand && expandedBand !== 'beacons' ? clients.filter((c) => c.band === expandedBand) : [];
  $: expandedBeacons = expandedBand === 'beacons' ? fleetBeacons : [];
  $: expandedCount = expandedBand === 'beacons' ? expandedBeacons.length : expandedItems.length;
  $: expandedHubIdx = expandedBand ? topoHubs.findIndex((h) => h.key === expandedBand) : -1;
  $: expandedHubX = expandedHubIdx >= 0 ? hubX(expandedHubIdx, topoHubs.length) : RX;
  $: rowGap = expandedBand === 'beacons' ? 114 : 100;
  $: expandedRows = Math.ceil(expandedCount / DEV_PER_ROW) || 0;
  $: svgH = Y + 70 + (expandedBand ? 145 + Math.max(0, expandedRows - 1) * rowGap : 0);

  function spreadX(i: number, n: number, spread: number) {
    return n <= 1 ? RX : RX - spread / 2 + (spread / (n - 1)) * i;
  }
  function hubX(i: number, n: number) { return spreadX(i, n, HUB_SPREAD); }
  function devX(i: number, total: number) {
    const col = i % DEV_PER_ROW;
    const row = Math.floor(i / DEV_PER_ROW);
    const len = Math.min(DEV_PER_ROW, total - row * DEV_PER_ROW);
    return spreadX(col, len, DEV_SPREAD);
  }
  function devY(i: number) { return Y + 150 + Math.floor(i / DEV_PER_ROW) * rowGap; }
  function toggleBand(b: Band | 'beacons') { expandedBand = expandedBand === b ? null : b; }
  function bars(sig: number) { return [1, 2, 3, 4].map((n) => n <= sig); }
  $: selClient = clients.find((c) => c.id === selected) || null;
  $: selBeacon = selected.startsWith('beacon:') ? fleetBeacons.find((b) => b.ip === selected.slice(7)) || null : null;
  const apInfoFor = (mac: string) => fleetApByMac[mac.toUpperCase()] || null;

  $: activeRadios = radios.filter((r) => !r.disabled);
  $: primarySsid = activeRadios[0]?.ssid || radios[0]?.ssid || 'Not configured';
  $: extraSsidsCount = Math.max(0, new Set(activeRadios.map((r) => r.ssid).filter(Boolean)).size - 1);
  $: wifiClientsCount = clients.filter((c) => c.band === '24' || c.band === '5' || c.band === '6').length;
  $: wiredClientsCount = clients.filter((c) => c.band === 'wired').length;
  // Health card: last fleet Config Health report (Shell runs the scan in the background) and
  // the shared Network Doctor result (re-run at most every DOCTOR_CACHE_MS).
  $: auditReport = $fleetAuditState.report;
  $: auditRouters = auditReport?.routers.length ?? 0;
  $: auditFindings = auditReport?.findings.length ?? 0;
  $: auditCritical = auditReport?.findings.filter((f) => f.severity === 'critical').length ?? 0;
  $: auditOutOfSync = auditReport?.routers.filter((r) => r.outOfSync).length ?? 0;
  $: healthSummaryLabel = auditReport
    ? `${auditRouters} routers scanned, ${auditFindings} findings, ${auditCritical} critical, ${auditOutOfSync} access points out of sync`
    : 'not scanned yet';
  $: doctorIssues = issueCounts($doctorState.findings);

  $: flagSummary = countDeviceControlFlags({ blockedByMac, parentalByMac, bwByMac });
  $: downtimeSummary = summarizeDowntime(wanEvents);
  $: conntrackPct = hw.conntrackCount != null && hw.conntrackMax ? Math.min(100, Math.round((hw.conntrackCount / hw.conntrackMax) * 100)) : null;
  $: activeDns = (() => {
    const custom = (dnsCfg?.servers ?? []).map((s) => s.trim()).filter((s) => s && !s.startsWith('/'));
    const upstream = (wan?.dns ?? []).map((s) => s.trim()).filter(Boolean);
    const list = custom.length ? (dnsCfg?.noresolv ? custom : [...custom, ...upstream]) : upstream;
    return [...new Set(list)];
  })();
  $: filtered = query.trim()
    ? clients.filter((c) => {
        const q = query.toLowerCase();
        const ap = apInfoFor(c.mac)?.apName || gatewayApLabel;
        return c.name.toLowerCase().includes(q) || c.ip.toLowerCase().includes(q) || c.mac.toLowerCase().includes(q) || ap.toLowerCase().includes(q);
      })
    : clients;
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Everything at a glance — status cards, connected devices, physical ports, and live topology.</p>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    <button class="btn" on:click={() => go('speedlog')}>Speed &amp; Uptime</button>
    <button class="btn" on:click={() => go('wizard')}>Setup Wizard</button>
    <button class="btn" on:click={() => go('diag')}>Diagnostics</button>
  </div>
</div>

{#if loading}
  <div class="home-cards">
    {#each [1, 2, 3, 4, 5, 6] as _}
      <div class="hcard"><div class="skel" style="height:24px;width:60%"></div><div class="skel" style="height:16px"></div></div>
    {/each}
  </div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px">
    <p style="color:var(--crit);margin:0 0 14px">{error}</p>
    <button class="btn primary" on:click={() => { loading = true; loadAll(); }}>Retry</button>
  </div></div>
{:else}
  <!-- 6 Big Action/Summary Cards -->
  <div class="home-cards">
    <button class="hcard" type="button" on:click={() => go('wan')}>
      <div class="hcard-top">
        <div class="hcard-id">
          <span class="hcard-ic {wan?.up ? 'tone-good' : 'tone-crit'}"><Icon name="i-wan" size={18} /></span>
          <span class="hcard-title">Internet</span>
        </div>
        <span class="statechip {wan?.up ? 'st-ok' : 'st-paused'}">{wan?.up ? 'Online' : 'Offline'}</span>
      </div>
      <div>
        <div class="hcard-hero">
          <span class="hero-main mono">{wan?.up ? (isPrivateIp(wan?.ipv4) ? (publicIp ?? wan?.ipv4) : (wan?.ipv4 ?? 'Connected')) : 'Disconnected'}</span>
          {#if wan?.proto}<small class="mono">{wan.proto}</small>{/if}
        </div>
        {#if wan?.up && isPrivateIp(wan?.ipv4) && publicIp && wan?.ipv4 && publicIp !== wan.ipv4}
          <div class="hcard-sub mono" style="margin-top:4px">WAN IP: {wan.ipv4}</div>
        {/if}
      </div>
      <div class="hcard-foot">
        <span class="hcard-sub mono">
          {wan?.gateway ? `GW ${wan.gateway}` : 'WAN link'}{wan?.uptimeSec ? ` · Up ${formatUptime(wan.uptimeSec)}` : ''}{downtimeSummary.outageCount > 0 ? ` · ${downtimeSummary.outageCount} outage${downtimeSummary.outageCount === 1 ? '' : 's'}` : ''}
        </span>
        <span class="hcard-chev" aria-hidden="true">›</span>
      </div>
    </button>

    <button class="hcard" type="button" on:click={() => go('wireless')}>
      <div class="hcard-top">
        <div class="hcard-id">
          <span class="hcard-ic tone-cyan"><Icon name="i-wifi" size={18} /></span>
          <span class="hcard-title">Wi-Fi</span>
        </div>
        <span class="statechip {activeRadios.length ? 'st-ok' : 'st-sched'}">{activeRadios.length}/{radios.length || 0} radios</span>
      </div>
      <div class="hcard-hero">
        <span class="hero-main">{primarySsid}</span>
        {#if extraSsidsCount > 0}<small>+{extraSsidsCount} more</small>{/if}
      </div>
      <div class="hcard-foot">
        <div class="hcard-chips">
          {#if activeRadios.length}
            {#each activeRadios as r}<span class="bandchip {bandClass[r.band]}">{r.bandLabel}</span>{/each}
          {:else}
            <span class="hcard-sub">No active Wi-Fi radios</span>
          {/if}
        </div>
        <span class="hcard-chev" aria-hidden="true">›</span>
      </div>
    </button>

    <button class="hcard" type="button" on:click={() => go('devices')}>
      <div class="hcard-top">
        <div class="hcard-id">
          <span class="hcard-ic tone-indigo"><Icon name="i-clients" size={18} /></span>
          <span class="hcard-title">Devices</span>
        </div>
        <span class="statechip st-ok">{clients.length} online</span>
      </div>
      <div class="hcard-hero">
        <span class="hero-main">{clients.length}</span>
        <small>connected now</small>
      </div>
      <div class="hcard-foot">
        <div class="hcard-chips">
          <span class="bandchip b5">{wifiClientsCount} Wi-Fi</span>
          <span class="bandchip bwired">{wiredClientsCount} Wired</span>
          {#if flagSummary.restrictedDevices > 0}
            <span class="statechip st-sched">{flagSummary.restrictedDevices} managed</span>
          {/if}
        </div>
        <span class="hcard-chev" aria-hidden="true">›</span>
      </div>
    </button>

    <button class="hcard" type="button" on:click={() => go('speedlog')}>
      <div class="hcard-top">
        <div class="hcard-id">
          <span class="hcard-ic tone-teal"><Icon name="i-qos" size={18} /></span>
          <span class="hcard-title">Speed</span>
        </div>
        <span style="display:inline-flex;align-items:center;gap:6px">
          <AutoRefreshBadge intervalMs={WAN_SAMPLE_MS} prefix="Live" active={Boolean(wan?.device)} updatedAt={wanRateAt} />
          <span class="chip mono" style="margin:0">{wan?.device || 'wan'}</span>
        </span>
      </div>
      <WanSpeedGraph device={wan?.up ? (wan?.device || '') : ''} bind:down={wanDownMbps} bind:up={wanUpMbps} bind:updatedAt={wanRateAt} />
      <div class="rate-row">
        <div class="rate down" title="Download">
          <span class="rate-ic" aria-hidden="true">↓</span>
          <span class="sr-only">Download</span>
          <span class="rate-v mono">{wanDownMbps != null ? wanDownMbps.toFixed(1) : '—'}</span>
          <span class="rate-u">Mbps</span>
        </div>
        <div class="rate up" title="Upload">
          <span class="rate-ic" aria-hidden="true">↑</span>
          <span class="sr-only">Upload</span>
          <span class="rate-v mono">{wanUpMbps != null ? wanUpMbps.toFixed(1) : '—'}</span>
          <span class="rate-u">Mbps</span>
        </div>
      </div>
      <div class="hcard-foot">
        {#if latestSpeedTest}
          <span class="lt" title="Last speed test: download {Math.round(latestSpeedTest.downMbps)} Mbps, upload {Math.round(latestSpeedTest.upMbps)} Mbps">
            <span class="lt-tag">Last test</span>
            <span class="lt-v down mono"><span class="lt-ar" aria-hidden="true">↓</span><span class="sr-only">Download</span>{Math.round(latestSpeedTest.downMbps)}</span>
            <span class="lt-v up mono"><span class="lt-ar" aria-hidden="true">↑</span><span class="sr-only">Upload</span>{Math.round(latestSpeedTest.upMbps)}</span>
            <span class="lt-meta">Mbps{latestSpeedTest.pingMs > 0 ? ` · ${Math.round(latestSpeedTest.pingMs)} ms` : ''}{speedTestAgo(latestSpeedTest.ts) ? ` · ${speedTestAgo(latestSpeedTest.ts)}` : ''}</span>
          </span>
        {:else}
          <span class="hcard-sub">Live throughput · Speed &amp; Uptime log</span>
        {/if}
        <span class="hcard-chev" aria-hidden="true">›</span>
      </div>
    </button>

    <!-- Security + Health share the one grid cell Security used to fill alone. -->
    <div class="hcard-pair">
      <div
        class="hcard hcard-half"
        role="button"
        tabindex="0"
        aria-label="Security: open Firewall"
        on:click={onSecurityClick}
        on:keydown={onSecurityKeydown}
      >
        <div class="hcard-top">
          <div class="hcard-id">
            <span class="hcard-ic tone-warn"><Icon name="i-shield" size={18} /></span>
            <span class="hcard-title">Security</span>
          </div>
          <span class="hcard-chev" aria-hidden="true">›</span>
        </div>
        <div class="sec-body">
          {#if hw.conntrackCount != null}
            <div class="hcard-hero">
              <span class="hero-main">{hw.conntrackCount}</span>
              {#if hw.conntrackMax}<small>/ {hw.conntrackMax}</small>{/if}
            </div>
            <div class="half-k">Active sessions <Help text="Active firewall and NAT network sessions currently tracked by the router. One device can open many sessions at once — this is not your connected device count." /></div>
            {#if conntrackPct != null}
              <div class="mbar"><i class={meterTone(conntrackPct)} style="width:{conntrackPct}%"></i></div>
            {/if}
          {:else}
            <div class="hcard-hero"><span class="hero-main">Protected</span></div>
            <div class="half-k">nftables firewall</div>
          {/if}
        </div>
        <div class="half-flags">
          <div class="half-flags-h">
            <span class="statechip st-ok">fw4 active</span>
            {#if !flagSummary.restrictedDevices}<span class="half-k">No device limits</span>{/if}
          </div>
          {#if flagSummary.restrictedDevices}
            <div class="flag-grid">
              <span class="flag crit" class:zero={!flagSummary.blocked}><b class="mono">{flagSummary.blocked}</b>Blocked</span>
              <span class="flag crit" class:zero={!flagSummary.paused}><b class="mono">{flagSummary.paused}</b>Paused</span>
              <span class="flag warn" class:zero={!flagSummary.scheduled}><b class="mono">{flagSummary.scheduled}</b>Parental</span>
              <span class="flag warn" class:zero={!flagSummary.limited}><b class="mono">{flagSummary.limited}</b>Limited</span>
            </div>
          {/if}
        </div>
      </div>

      <div class="hcard hcard-half hcard-static">
        <div class="hcard-top">
          <div class="hcard-id">
            <span class="hcard-ic tone-lime"><Icon name="i-diag" size={18} /></span>
            <span class="hcard-title">Health</span>
          </div>
        </div>
        <button type="button" class="hl-link hl-list" on:click={() => go('health')} aria-label="Config Health: {healthSummaryLabel}">
          {#if auditReport}
            <span class="hl-row"><span>Routers scanned</span><b class="mono">{auditRouters}</b></span>
            <span class="hl-row" class:warn={auditFindings > 0}><span>Findings</span><b class="mono">{auditFindings}</b></span>
            <span class="hl-row" class:crit={auditCritical > 0}><span>Critical</span><b class="mono">{auditCritical}</b></span>
            <span class="hl-row" class:warn={auditOutOfSync > 0}><span>Out-of-sync APs</span><b class="mono">{auditOutOfSync}</b></span>
          {:else if $fleetAuditState.loading}
            <span class="hl-wait">Scanning config…</span>
          {:else}
            <span class="hl-wait">Not scanned yet</span>
          {/if}
        </button>
        <button type="button" class="hl-link hl-doc" on:click={() => go('doctor')}>
          <span class="hl-doc-k">Network Doctor</span>
          {#if $doctorState.lastRunAt}
            {#if doctorIssues.crit}
              <span class="statechip st-paused">{doctorIssues.crit} critical</span>
            {:else if doctorIssues.warn}
              <span class="statechip st-sched">{doctorIssues.warn} {doctorIssues.warn === 1 ? 'warning' : 'warnings'}</span>
            {:else}
              <span class="statechip st-ok">All clear</span>
            {/if}
          {:else}
            <span class="hcard-sub">{$doctorState.loading ? 'Checking…' : 'Not run yet'}</span>
          {/if}
          <span class="hcard-chev" aria-hidden="true">›</span>
        </button>
      </div>
    </div>

    <button class="hcard" type="button" on:click={() => go('admin')}>
      <div class="hcard-top">
        <div class="hcard-id">
          <span class="hcard-ic tone-slate"><Icon name="i-admin" size={18} /></span>
          <span class="hcard-title">System</span>
        </div>
        <span class="chip mono" style="margin:0">{hw.tempC != null ? `${hw.tempC}°C · ` : ''}{formatUptime(sys?.uptimeSec ?? 0)}</span>
      </div>
      <div class="hcard-meters">
        {#if routerClock}
          <div class="hmeter hclock" title="Current time on the router, in its configured time zone">
            <span class="ml">Time</span>
            <span class="hclock-v"><Icon name="i-clock" size={12} /><b class="mono">{routerTimeText}</b><span>{routerDateText}</span></span>
          </div>
        {/if}
        <div class="hmeter">
          <span class="ml">CPU</span>
          {#if sys?.cpuUsedPct != null}
            <div class="mbar"><i class={meterTone(sys.cpuUsedPct)} style="width:{sys.cpuUsedPct}%"></i></div>
            <span class="mv mono">{sys.cpuUsedPct}%</span>
          {:else if sys?.load1 != null}
            <div class="mbar"><i class="ok" style="width:{Math.min(100, Math.round(sys.load1 * 25))}%"></i></div>
            <span class="mv mono">{sys.load1.toFixed(2)}</span>
          {:else}
            <div class="mbar"><i class="ok" style="width:0%"></i></div>
            <span class="mv mono">—</span>
          {/if}
        </div>
        <div class="hmeter">
          <span class="ml">RAM</span>
          <div class="mbar"><i class={meterTone(sys?.memUsedPct)} style="width:{sys?.memUsedPct ?? 0}%"></i></div>
          <span class="mv mono">{sys?.memUsedPct ?? 0}%</span>
        </div>
        {#if sys?.storageTotalKb != null && sys?.storageUsedPct != null}
          <div class="hmeter">
            <span class="ml">Storage</span>
            <div class="mbar"><i class={meterTone(sys.storageUsedPct)} style="width:{sys.storageUsedPct}%"></i></div>
            <span class="mv mono">{sys.storageUsedPct}%</span>
          </div>
        {/if}
        {#if sys?.tmpTotalKb != null && sys?.tmpUsedPct != null}
          <div class="hmeter" title="RAM disk (/tmp): temporary space in memory for logs, DHCP leases and package downloads. {formatBytes((sys.tmpUsedKb ?? 0) * 1024)} used of {formatBytes(sys.tmpTotalKb * 1024)}. It is cleared on reboot.">
            <span class="ml">RAM disk</span>
            <div class="mbar" role="meter" aria-label="RAM disk (/tmp) usage" aria-valuemin="0" aria-valuemax="100" aria-valuenow={sys.tmpUsedPct}><i class={meterTone(sys.tmpUsedPct)} style="width:{sys.tmpUsedPct}%"></i></div>
            <span class="mv mono">{sys.tmpUsedPct}%</span>
          </div>
        {/if}
      </div>
      <div class="hcard-foot">
        <span class="hcard-sub">
          {#if sys?.storageTotalKb != null && sys?.storageFreeKb != null}
            {formatBytes(sys.storageFreeKb * 1024)} free of {formatBytes(sys.storageTotalKb * 1024)}
          {:else}
            {board?.firmware || 'Router system & admin'}
          {/if}
        </span>
        <span class="hcard-chev" aria-hidden="true">›</span>
      </div>
    </button>
  </div>

  <!-- Physical Ports: this router first, then every Adopted / Monitored AP (wrap-around pager). -->
  {#if sortedPorts.length || portPages.length > 1}
    {@const np = portPage && !portPage.self ? nodePorts[portPage.ip] : null}
    {@const shown = portPage?.self ? sortedPorts : (np?.ports ?? [])}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h">
        <h2>Physical Ports <span class="{portPage?.cls}" style="margin-left:4px">{portPage?.name}</span>
          {#if shown.length}<span class="cnt-pill">{shown.filter((p) => p.up).length} / {shown.length}</span>{/if}</h2>
        {#if portPages.length > 1}
          <div class="pp-nav" role="group" aria-label="Choose router">
            <button type="button" class="btn icon-only ghost" aria-label="Previous router" on:click={() => stepPortPage(-1)}>‹</button>
            <span class="hint mono" aria-live="polite">{portPageIdx + 1} / {portPages.length}</span>
            <button type="button" class="btn icon-only ghost" aria-label="Next router" on:click={() => stepPortPage(1)}>›</button>
          </div>
        {/if}
      </div>
      <div class="panel-b pp-body" style="padding:16px 20px">
        {#key portPage?.ip}
          <div in:fly={{ x: 40 * portDir, duration: 180 }}>
            {#if portPage?.self}
              <PortRack ports={sortedPorts} wanDevice={wan?.device || ''} active={portTrafficActive} labelForMac={clientLabelForMac} />
            {:else if !np || np.state === 'loading'}
              <div class="skel" style="height:96px"></div>
            {:else if np.state === 'locked'}
              <div class="pp-msg">
                <span>Sign in to <b>{portPage?.name}</b> to see its ports.</span>
                <button type="button" class="btn sm primary" on:click={() => signInNode(portPage!.ip)}>Sign in</button>
              </div>
            {:else if np.state === 'error' || !np.ports.length}
              <div class="pp-msg"><span>{np.state === 'error' ? `Could not read the ports of ${portPage?.name}.` : `${portPage?.name} reports no physical ports.`}</span>
                <button type="button" class="btn sm" on:click={() => loadNodePorts(portPage!.ip, true)}>Retry</button></div>
            {:else}
              <PortRack ports={np.ports} active={np.active} labelForMac={clientLabelForMac} />
            {/if}
          </div>
        {/key}
      </div>
    </div>
  {/if}

  <div class="grid map-grid">
    <div class="panel">
      <div class="panel-h" style="flex-wrap:wrap;gap:8px">
        <h2>Topology</h2>
        <div style="display:flex;align-items:center;gap:8px;margin-left:auto">
          <AutoRefreshBadge
            intervalMs={TOPOLOGY_POLL_MS}
            active={true}
            refreshing={refreshing || lightRefreshing}
            updatedAt={lastTopoUpdatedAt}
          />
          <button
            class="btn sm"
            type="button"
            aria-label="Refresh topology"
            title="Refresh topology"
            disabled={refreshing}
            on:click={manualRefresh}
          >
            <span class="topo-refresh-ic" class:spinning={refreshing}>
              <Icon name="i-refresh" size={14} />
            </span>
            Refresh
          </button>
        </div>
      </div>
      <div class="mapwrap">
        <svg class="topo" viewBox="0 0 {VW} {svgH}" role="img" aria-label="Network topology">
          <line class="link ilink" x1="400" y1="94" x2="400" y2="165" stroke-width="2.5" />
          {#each topoHubs as h, i (h.key)}
            <path class="link" d={`M400,245 C400,${Y - 60} ${hubX(i, topoHubs.length)},${Y - 60} ${hubX(i, topoHubs.length)},${Y - 30}`} stroke={h.color} stroke-width="2.5" />
          {/each}
          {#if expandedBand === 'beacons' && expandedHubIdx >= 0}
            {#each expandedBeacons as b, i (b.ip)}
              {@const dx = devX(i, expandedBeacons.length)}
              {@const dy = devY(i)}
              {@const isWifiBackhaul = b.backhaul === 'wireless'}
              <path
                class="link"
                d={`M${expandedHubX},${Y + 58} C${expandedHubX},${Y + 100} ${dx},${dy - 58} ${dx},${dy - 24}`}
                stroke={isWifiBackhaul ? 'var(--band-24)' : 'var(--band-wired)'}
                stroke-width="2"
                stroke-dasharray={isWifiBackhaul ? '5 4' : undefined}
                opacity="0.85"
              />
            {/each}
          {:else if expandedBand && expandedHubIdx >= 0}
            {#key expandedBand}
              {#each expandedItems as c, i (c.id)}
                {@const dx = devX(i, expandedItems.length)}
                {@const dy = devY(i)}
                <path class="link" d={`M${expandedHubX},${Y + 58} C${expandedHubX},${Y + 100} ${dx},${dy - 58} ${dx},${dy - 24}`} stroke={bandStroke[c.band]} stroke-width="2" opacity="0.8" />
              {/each}
            {/key}
          {/if}

          <g class="node" class:sel={selected === 'internet'} role="button" tabindex="0"
             on:click={() => (selected = 'internet')} on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = 'internet'; } }}>
            <text x="400" y="22" text-anchor="middle" font-size="12">Internet</text>
            <circle class="nbg" cx="400" cy="64" r="30" />
            <use class="inet-ic" href="#d-cloud" x="384" y="48" width="32" height="32" />
          </g>
          <g class="node" class:sel={selected === 'router'} role="button" tabindex="0"
             on:click={() => (selected = 'router')} on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = 'router'; } }}>
            <circle class="nbg-router" cx="400" cy="205" r="40" />
            <use class="router-ic" href="#d-router" x="378" y="183" width="44" height="44" />
            <text x="454" y="209" text-anchor="start" font-size="12.5" font-weight="700">{board?.model ?? 'Router'}</text>
          </g>
          {#each topoHubs as h, i (h.key)}
            <g class="node" class:sel={expandedBand === h.key} role="button" tabindex="0"
               aria-label={`${h.label} — ${h.count}`} aria-pressed={expandedBand === h.key}
               on:click={() => toggleBand(h.key)}
               on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBand(h.key); } }}>
              <circle class="nbg hub" cx={hubX(i, topoHubs.length)} cy={Y} r="30" style="--band:{h.color}" />
              <text class="hub-cnt" x={hubX(i, topoHubs.length)} y={Y + 6} text-anchor="middle" font-size="18" font-weight="700" style="fill:{h.color}">{h.count}</text>
              <text class="nlabel" x={hubX(i, topoHubs.length)} y={Y + 47} text-anchor="middle" font-size="11">{h.label}</text>
            </g>
          {/each}
          {#if expandedBand === 'beacons'}
            {#each expandedBeacons as b, i (b.ip)}
              {@const dx = devX(i, expandedBeacons.length)}
              {@const dy = devY(i)}
              {@const bColor = b.mode === 'monitor' ? 'var(--warn)' : 'var(--good)'}
              {@const bLink = b.backhaul === 'wireless' ? (b.signal != null ? `Wireless (${b.signal} dBm)` : 'Wireless') : (formatPortSpeed(b.linkSpeedMbps) || 'Wired')}
              <g class="node" class:sel={selected === `beacon:${b.ip}`} role="button" tabindex="0"
                 aria-label={`${b.name} (${b.mode === 'monitor' ? 'Monitored AP' : 'Adopted AP'}) — ${b.clientCount} devices`}
                 on:click={() => { selected = `beacon:${b.ip}`; }}
                 on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = `beacon:${b.ip}`; } }}>
                <circle class="nbg" cx={dx} cy={dy} r="24" style="stroke:{bColor}" />
                <use href="#d-router" x={dx - 13} y={dy - 13} width="26" height="26" color={bColor} />
                <circle cx={dx + 18} cy={dy - 17} r="10" fill="var(--accent)" />
                <text class="beacon-cnt" x={dx + 18} y={dy - 13.5} text-anchor="middle" font-size="10" font-weight="700">{b.clientCount}</text>
                <text class="nlabel" x={dx} y={dy + 38} text-anchor="middle" font-size="10.5" font-weight="600">{b.name}</text>
                <text x={dx} y={dy + 51} text-anchor="middle" font-size="9.5" fill="var(--muted)">{b.mode === 'monitor' ? 'Monitored' : 'Adopted'} · {bLink}</text>
              </g>
            {/each}
          {:else if expandedBand}
            {#key expandedBand}
              {#each expandedItems as c, i (c.id)}
                {@const dx = devX(i, expandedItems.length)}
                {@const dy = devY(i)}
                <g class="node" class:sel={$inspectedDeviceMac?.toUpperCase() === c.mac.toUpperCase()} role="button" tabindex="0" aria-label={c.name}
                   on:click={() => { inspectedDeviceMac.set(c.mac); }}
                   on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inspectedDeviceMac.set(c.mac); } }}>
                  <circle class="nbg" cx={dx} cy={dy} r="24" />
                  <use href={'#' + c.kind} x={dx - 13} y={dy - 13} width="26" height="26" color={bandStroke[c.band]} />
                  <text class="nlabel" x={dx} y={dy + 38} text-anchor="middle" font-size="10.5">{c.name.split(' ')[0]}</text>
                </g>
              {/each}
            {/key}
          {/if}
        </svg>
        <div class="legend">
          <span><i class="lg" style="background:var(--accent)"></i> 5 GHz</span>
          <span><i class="lg" style="background:var(--band-24)"></i> 2.4 GHz</span>
          <span><i class="lg" style="background:var(--band-wired)"></i> Wired</span>
          {#if fleetBeacons.length}
            <span><i class="lg" style="background:var(--band-beacon)"></i> Beacons</span>
            <span><i class="lg lg-dash" aria-hidden="true"></i> Wireless</span>
          {/if}
          <span style="opacity:.8">{expandedBand ? 'Tap a hub to collapse' : 'Tap a hub to expand'}</span>
        </div>
      </div>
    </div>

    <div class="panel detail">
      <div class="panel-h">
        <h2>{selected === 'router' ? 'This Router' : selected === 'internet' ? 'Internet' : selBeacon ? (selBeacon.name || 'Beacon') : 'Device'}</h2>
        {#if selected === 'router' || selected === 'internet'}
          <span class="statechip {wan?.up ? 'st-ok' : 'st-paused'}" style="margin-left:auto">{wan?.up ? 'Connected' : 'Disconnected'}</span>
        {:else if selBeacon}
          <span class="statechip {selBeacon.mode === 'monitor' ? 'st-sched' : 'st-ok'}" style="margin-left:auto">{selBeacon.mode === 'monitor' ? 'Monitored AP' : 'Adopted AP'}</span>
        {:else if selClient}
          <span class="statechip st-ok" style="margin-left:auto">Online</span>
        {/if}
      </div>
      <div class="panel-b">
        {#if selected === 'router'}
          <div class="big"><div class="devicon"><Icon name="d-router" size={24} /></div><div style="min-width:0"><b>{board?.model ?? 'Router'}</b><div class="m mono">{board?.hostname ?? 'openwrt'}</div></div></div>
          <div class="ro-box" style="width:100%">
            <div class="ro-row"><span class="ro-tag">Firmware</span><span class="ro-val mono fw-ellipsis" title={board?.firmware ?? ''}>{board?.firmware ?? '—'}</span></div>
            {#if wan?.up && isPrivateIp(wan?.ipv4) && publicIp && publicIp !== wan?.ipv4}
              <div class="ro-row"><span class="ro-tag">Public IP</span><span class="ro-val mono">{publicIp}</span></div>
            {/if}
            <div class="ro-row"><span class="ro-tag">WAN IP</span><span class="ro-val mono">{wan?.ipv4 ? `${wan.ipv4}${wan.ipv4Mask != null ? `/${wan.ipv4Mask}` : ''}` : '—'}</span></div>
            <div class="ro-row"><span class="ro-tag">Subnet</span><span class="ro-val mono">{wan?.ipv4 ? (formatSubnetRange(wan.ipv4, wan.ipv4Mask ?? 24) || '—') : '—'}</span></div>
            <div class="ro-row"><span class="ro-tag">Gateway</span><span class="ro-val mono">{wan?.gateway ?? '—'}</span></div>
            <div class="ro-row"><span class="ro-tag">Active DNS</span><span class="ro-val mono">{activeDns.length ? activeDns.join(', ') : '—'}</span></div>
            <div class="ro-row"><span class="ro-tag">Uptime</span><span class="ro-val mono">{formatUptime(sys?.uptimeSec ?? 0)}</span></div>
            {#if sys?.storageTotalKb != null && sys?.storageFreeKb != null}
              <div class="ro-row"><span class="ro-tag">Storage</span><span class="ro-val mono">{formatBytes((sys.storageUsedKb ?? 0) * 1024)} / {formatBytes(sys.storageTotalKb * 1024)} ({formatBytes(sys.storageFreeKb * 1024)} free)</span></div>
            {/if}
            <div class="ro-row"><span class="ro-tag">Devices</span><span class="ro-val mono">{clients.length} online</span></div>
          </div>
          {#if diag && clients.length && clients.every((c) => c.band === '?')}
            <div class="hint" style="margin-top:10px">Wi-Fi status unavailable: {diag}</div>
          {/if}
        {:else if selected === 'internet'}
          <div class="big"><div class="devicon"><Icon name="d-cloud" size={24} /></div><div><b>WAN · {wan?.up ? 'Connected' : 'Offline'}</b><div class="m">{wan?.proto || 'wan'}</div></div></div>
          <div class="ro-box" style="width:100%">
            {#if isPrivateIp(wan?.ipv4)}
              <div class="ro-row">
                <span class="ro-tag">Public IP</span>
                {#if publicIp}
                  <span class="ro-val mono">{publicIp}</span>
                {:else}
                  <span class="ro-val">
                    <button class="btn sm" type="button" on:click={lookupPublicIp} disabled={publicIpBusy}
                      title="Your router is behind another router or carrier NAT. This asks api.ipify.org (an internet service) for your public address.">
                      {publicIpBusy ? 'Looking up…' : 'Look up'}
                    </button>
                  </span>
                {/if}
              </div>
              <div class="ro-row"><span class="ro-tag">WAN IP</span><span class="ro-val mono">{wan?.ipv4}{wan?.ipv4Mask != null ? `/${wan.ipv4Mask}` : ''}</span></div>
            {:else}
              <div class="ro-row"><span class="ro-tag">IP address</span><span class="ro-val mono">{wan?.ipv4 ? `${wan.ipv4}${wan.ipv4Mask != null ? `/${wan.ipv4Mask}` : ''}` : '—'}</span></div>
            {/if}
            <div class="ro-row"><span class="ro-tag">Subnet</span><span class="ro-val mono">{wan?.ipv4 ? (formatSubnetRange(wan.ipv4, wan.ipv4Mask ?? 24) || '—') : '—'}</span></div>
            <div class="ro-row"><span class="ro-tag">Gateway</span><span class="ro-val mono">{wan?.gateway ?? '—'}</span></div>
            <div class="ro-row"><span class="ro-tag">Active DNS</span><span class="ro-val mono">{wan?.dns?.join(', ') || '—'}</span></div>
            <div class="ro-row"><span class="ro-tag">Uptime</span><span class="ro-val mono">{formatUptime(wan?.uptimeSec ?? 0)}</span></div>
          </div>
          {#if isPrivateIp(wan?.ipv4)}
            <div class="hint" style="margin-top:10px">Your ISP puts this router behind carrier-grade NAT. Port forwarding and DMZ cannot be reached from outside; Tailscale or outbound WireGuard still work.</div>
          {/if}
          <div style="margin-top:12px">
            <button class="btn sm" type="button" on:click={() => go('speedlog')}>Speed &amp; Uptime ›</button>
          </div>
        {:else if selClient}
          {@const macKey = selClient.mac.toUpperCase()}
          {@const ap = apInfoFor(selClient.mac)}
          {@const badges = getDeviceStatusBadges({ blocked: blockedByMac[macKey] ?? false, parental: parentalByMac[macKey] ?? null, bandwidth: bwByMac[macKey] ?? null })}
          <div class="big"><div class="devicon"><Icon name={selClient.kind} size={24} /></div><div><b>{selClient.name}</b><div class="m mono">{selClient.mac}</div></div></div>
          <div class="ro-box" style="width:100%">
            <div class="ro-row"><span class="ro-tag">AP / Node</span><span class="ro-val">{ap?.apName || gatewayApLabel}</span></div>
            <div class="ro-row"><span class="ro-tag">Connection</span><span class="ro-val"><span class="bandchip {bandClass[selClient.band]}">{bandName[selClient.band]}</span></span></div>
            <div class="ro-row"><span class="ro-tag">IP address</span><span class="ro-val mono">{selClient.ip}</span></div>
            <div class="ro-row"><span class="ro-tag">Signal</span><span class="ro-val"><span class="sig">{#each bars(selClient.signal) as on, bi}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}</span></span></div>
            {#if badges.length}
              <div class="ro-row">
                <span class="ro-tag">Controls</span>
                <span class="ro-val" style="display:flex;gap:5px;flex-wrap:wrap">
                  {#each badges as b}<span class="statechip {b.cls}" title={b.title}>{b.text}</span>{/each}
                </span>
              </div>
            {/if}
          </div>
          <button class="btn primary" style="width:100%;justify-content:center;margin-top:12px" on:click={() => selClient && inspectedDeviceMac.set(selClient.mac)}>Manage device</button>
        {:else if selBeacon}
          <div class="big"><div class="devicon"><Icon name="d-router" size={24} /></div><div style="min-width:0"><b>{selBeacon.name}</b><div class="m mono">{selBeacon.ip}</div></div></div>
          <div class="ro-box" style="width:100%">
            <div class="ro-row"><span class="ro-tag">Mode</span><span class="ro-val">{selBeacon.mode === 'monitor' ? 'Monitored AP' : 'Adopted AP'}</span></div>
            <div class="ro-row"><span class="ro-tag">Backhaul</span><span class="ro-val">{selBeacon.backhaul === 'wireless' ? (selBeacon.signal != null ? `Wireless (${selBeacon.signal} dBm)` : 'Wireless') : (`Wired${selBeacon.port ? ` · ${selBeacon.port}` : ''}${selBeacon.linkSpeedMbps ? ` (${formatPortSpeed(selBeacon.linkSpeedMbps)})` : ''}`)}</span></div>
            <div class="ro-row"><span class="ro-tag">Devices</span><span class="ro-val mono">{selBeacon.clientCount} {selBeacon.authenticated ? 'verified on AP' : 'estimated'}</span></div>
            <div class="ro-row"><span class="ro-tag">Beacon session</span><span class="ro-val">{selBeacon.authenticated ? 'Signed in' : 'Not signed in'}</span></div>
          </div>
          <div style="display:flex;gap:8px;margin-top:12px">
            <button class="btn primary" style="flex:1;justify-content:center" on:click={() => { if (selBeacon) { pendingManageBeaconIp.set(selBeacon.ip); go('beacons'); } }}>Manage Beacon</button>
            <button class="btn" style="flex:1;justify-content:center" on:click={() => { if (selBeacon) { pendingDevicesApFilter.set(selBeacon.ip); go('devices'); } }}>View Devices</button>
          </div>
        {:else}
          <p class="hint">Select a device on the map.</p>
        {/if}
      </div>
    </div>
  </div>

  <div class="panel" style="margin-top:18px">
    <div class="panel-h">
      <h2>Connected Devices <span class="cnt-pill">{filtered.length}{#if filtered.length !== clients.length} / {clients.length}{/if}</span></h2>
      <input class="tsearch" type="search" placeholder="Search name, IP, or MAC…" bind:value={query} aria-label="Search connected devices" />
    </div>
    <div style="overflow-x:auto">
      <table class="clients">
        <thead><tr><th>Device</th><th>AP / Node</th><th>IP Address</th><th>Connection</th><th>Signal</th></tr></thead>
        <tbody>
          {#each filtered as c}
            {@const macKey = c.mac.toUpperCase()}
            {@const ap = apInfoFor(c.mac)}
            {@const badges = getDeviceStatusBadges({ blocked: blockedByMac[macKey] ?? false, parental: parentalByMac[macKey] ?? null, bandwidth: bwByMac[macKey] ?? null })}
            <tr class:sel={$inspectedDeviceMac?.toUpperCase() === macKey} on:click={() => { inspectedDeviceMac.set(c.mac); }}>
              <td>
                <div class="cname">
                  <span class="mi"><Icon name={c.kind} size={17} /></span>
                  <span>
                    <b>{c.name}</b>
                    <small class="mono">{c.mac}{#if c.signalDbm != null} · {c.signalDbm} dBm{/if}</small>
                    {#if badges.length}
                      <div class="dev-flags">
                        {#each badges as b}
                          <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
                        {/each}
                      </div>
                    {/if}
                  </span>
                </div>
              </td>
              <td>
                <span class={apRoleCls(ap?.apIp || lastFleetSnap?.gatewayIp || 'gateway')}>{ap?.apName || gatewayApLabel}</span>
                {#if ap && ap.vlanId !== '—'}
                  <span class="statechip st-sched" style="margin-left:4px">VLAN {ap.vlanId}</span>
                {/if}
                {#if ap?.portLabel}
                  <div class="hint mono" style="font-size:11.5px;margin-top:3px">{ap.portLabel}{ap.linkSpeedMbps ? ` · ${formatPortSpeed(ap.linkSpeedMbps)}` : ''}</div>
                {/if}
              </td>
              <td class="mono">{c.ip}</td>
              <td><span class="bandchip {bandClass[c.band]}">{bandName[c.band]}</span></td>
              <td><span class="sig">{#each bars(c.signal) as on, bi}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}</span></td>
            </tr>
          {/each}
          {#if !clients.length}
            <tr><td colspan="5" style="color:var(--muted);padding:22px">No connected devices seen yet.</td></tr>
          {:else if !filtered.length}
            <tr><td colspan="5" style="color:var(--muted);padding:22px">No devices match “{query}”.</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>

  <LuciMap maxWidth="none" rows={[
    { what: 'Router overview, hardware port status, WAN status, radios & connected devices', luci: 'Status → Overview (edit via Network → Interfaces / Wireless / Switch)' }
  ]} />
{/if}

<style>
  .pp-nav { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; }
  .pp-nav .btn { font-size: 18px; line-height: 1; }
  .pp-body { overflow: hidden; }
  .pp-msg { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; min-height: 96px; color: var(--muted); }
  .topo-refresh-ic { display: inline-flex; align-items: center; justify-content: center; }
  .topo-refresh-ic.spinning { animation: spin .7s linear infinite; }
  @media (prefers-reduced-motion: reduce) {
    .topo-refresh-ic.spinning { animation-duration: 1.5s; }
  }
</style>
