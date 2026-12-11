<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    getBoard, getSysInfo, getWan, getClients, getDevices, getHardwareTelemetry,
    formatUptime, formatBytes, formatPortSpeed, isPrivateIp, getPublicIp, wifiDiag, bandName, bandStroke, bandClass,
    type BoardInfo, type SysInfo, type WanStatus, type Client, type Band, type HardwareTelemetry
  } from '../lib/net';
  import { loadWireless, type WifiRadio } from '../lib/wireless';
  import { loadDnsAndRecords, type DnsCfg } from '../lib/lan';
  import { loadBlockedByMac, getDeviceStatusBadges, countDeviceControlFlags } from '../lib/devices';
  import { loadParental, type ParentalRule } from '../lib/parental';
  import { loadBandwidthState, type BandwidthLimit } from '../lib/bandwidth';
  import { summarizeDowntime, type SpeedTestResult, type WanEvent } from '../lib/monitor';
  import { apRoleClass, collectFleetSnapshot, type FleetBeaconNode } from '../lib/fleet';
  import { call } from '../lib/ubus';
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
  let diag = '';
  let selected: string = 'router';
  let expandedBand: Band | 'beacons' | null = null;
  let query = '';
  let timer: ReturnType<typeof setInterval> | undefined;

  let wanDownMbps: number | null = null;
  let wanUpMbps: number | null = null;
  let prevWanBytes: { rx: number; tx: number; ts: number } | null = null;
  let prevPortBytes: Record<string, number> = {};
  let portTrafficActive: Record<string, boolean> = {};
  let selectedPort: string | null = null;
  let wanEvents: WanEvent[] = [];
  let latestSpeedTest: SpeedTestResult | null = null;
  let fleetBeacons: FleetBeaconNode[] = [];
  let gatewayApLabel = 'Gateway';
  let fleetApByMac: Record<string, { apName: string; apIp: string; vlanId: string; portLabel: string; linkSpeedMbps: number | null }> = {};
  let lastFleetSnap: Awaited<ReturnType<typeof collectFleetSnapshot>> | null = null;

  function apRoleCls(ip: string): string {
    return apRoleClass(fleetBeacons, ip, {
      ip: lastFleetSnap?.gatewayIp,
      role: lastFleetSnap?.meshRole,
      mode: lastFleetSnap?.meshMode,
      controllerIp: lastFleetSnap?.controllerIp
    });
  }

  function applyFleetSnap(snap: Awaited<ReturnType<typeof collectFleetSnapshot>> | null) {
    if (!snap) return;
    lastFleetSnap = snap;
    fleetBeacons = snap.beacons;
    gatewayApLabel = snap.selfLabel;
    const nextMap: typeof fleetApByMac = {};
    for (const d of snap.devices) {
      nextMap[d.mac.toUpperCase()] = {
        apName: d.apName || gatewayApLabel,
        apIp: d.apIp || snap.gatewayIp,
        vlanId: d.vlanId || '—',
        portLabel: d.portLabel || '',
        linkSpeedMbps: d.linkSpeedMbps ?? null
      };
    }
    fleetApByMac = nextMap;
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
    const active: Record<string, boolean> = {};
    const nextTotals: Record<string, number> = {};
    for (const p of nextPorts) {
      const total = (p.rxBytes ?? 0) + (p.txBytes ?? 0);
      nextTotals[p.name] = total;
      const prev = prevPortBytes[p.name];
      active[p.name] = p.up && prev != null && total > prev;
    }
    prevPortBytes = nextTotals;
    portTrafficActive = active;
  }

  function isWanPort(portName: string): boolean {
    if (wan?.device && portName === wan.device) return true;
    return /^wan/i.test(portName);
  }

  function formatPortTitle(portName: string): string {
    if (isWanPort(portName)) return 'WAN';
    return portName.replace(/^([a-zA-Z]+)(\d+)$/, (_, a, n) => `${a} ${n}`).toUpperCase();
  }

  function portSpeedLabel(up: boolean, speedMbps: number | null): string {
    if (!up || !speedMbps || speedMbps <= 0) return '';
    if (speedMbps >= 1000) return `${Number((speedMbps / 1000).toFixed(1))} G`;
    return `${Math.round(speedMbps)}M`;
  }

  function portTier(up: boolean, speedMbps: number | null): { cls: string; bars: number } {
    if (!up) return { cls: 't-down', bars: 0 };
    if (speedMbps != null && speedMbps >= 10000) return { cls: 't-10g', bars: 5 };
    if (speedMbps != null && speedMbps >= 2500) return { cls: 't-25g', bars: 5 };
    if (speedMbps != null && speedMbps >= 1000) return { cls: 't-1g', bars: 5 };
    if (speedMbps != null && speedMbps >= 100) return { cls: 't-100m', bars: 3 };
    if (speedMbps != null && speedMbps > 0) return { cls: 't-10m', bars: 1 };
    return { cls: 't-1g', bars: 3 };
  }

  $: sortedPorts = (() => {
    const _wanDev = wan?.device;
    return [...hw.ports].sort((a, b) => {
      const aw = isWanPort(a.name) || (_wanDev && a.name === _wanDev) ? 0 : 1;
      const bw = isWanPort(b.name) || (_wanDev && b.name === _wanDev) ? 0 : 1;
      if (aw !== bw) return aw - bw;
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });
  })();
  $: selectedPortInfo = selectedPort ? sortedPorts.find((p) => p.name === selectedPort) ?? null : null;

  function clientLabelForMac(mac: string): string {
    const c = clients.find((x) => x.mac === mac);
    if (!c) return mac;
    const label = c.name && c.name !== c.ip && c.name !== mac ? `${c.name} (${c.ip})` : c.ip;
    return label ? `${mac} · ${label}` : mac;
  }

  function updateWanRate(devs: { name: string; rxBytes: number; txBytes: number }[], wanDev: string) {
    const d = devs.find((x) => x.name === wanDev);
    if (!d) return;
    const now = performance.now();
    if (prevWanBytes && now > prevWanBytes.ts) {
      const dt = (now - prevWanBytes.ts) / 1000;
      wanDownMbps = Math.max(0, ((d.rxBytes - prevWanBytes.rx) * 8) / dt / 1e6);
      wanUpMbps = Math.max(0, ((d.txBytes - prevWanBytes.tx) * 8) / dt / 1e6);
    }
    prevWanBytes = { rx: d.rxBytes, tx: d.txBytes, ts: now };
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

  async function refreshControlFlags() {
    try {
      const [c, blk, pMap, bwState, fleetSnap] = await Promise.all([
        getClients().catch(() => clients),
        loadBlockedByMac().catch(() => ({} as Record<string, boolean>)),
        loadParental().catch(() => ({} as Record<string, ParentalRule>)),
        loadBandwidthState().catch(() => ({ limits: {} as Record<string, BandwidthLimit>, flowOffloading: false })),
        collectFleetSnapshot().catch(() => lastFleetSnap)
      ]);
      clients = c;
      blockedByMac = blk;
      parentalByMac = pMap;
      bwByMac = bwState.limits;
      applyFleetSnap(fleetSnap);
    } catch { /* ignore */ }
  }

  async function loadAll() {
    try {
      const [b, s, w, c, r, h, devs, dnsRes, blk, pMap, bwState, monSt, fleetSnap] = await Promise.all([
        getBoard(),
        getSysInfo(),
        getWan(),
        getClients(),
        loadWireless().catch(() => [] as WifiRadio[]),
        getHardwareTelemetry().catch(() => ({ ports: [], conntrackCount: null, conntrackMax: null, tempC: null })),
        getDevices().catch(() => []),
        loadDnsAndRecords().catch(() => null),
        loadBlockedByMac().catch(() => ({} as Record<string, boolean>)),
        loadParental().catch(() => ({} as Record<string, ParentalRule>)),
        loadBandwidthState().catch(() => ({ limits: {} as Record<string, BandwidthLimit>, flowOffloading: false })),
        call<any>('flux.monitor', 'status', {}, { retries: 0 }).catch(() => null),
        collectFleetSnapshot().catch(() => null)
      ]);
      board = b; sys = s; wan = w; clients = c; radios = r; hw = h; diag = wifiDiag;
      blockedByMac = blk; parentalByMac = pMap; bwByMac = bwState.limits;
      applyFleetSnap(fleetSnap);
      if (monSt?.available) {
        wanEvents = Array.isArray(monSt.events) ? monSt.events : [];
        latestSpeedTest = Array.isArray(monSt.results) && monSt.results.length ? monSt.results[0] : null;
      }
      if (dnsRes) dnsCfg = dnsRes.dns;
      updateWanRate(devs, w.device);
      updatePortActivity(h.ports);
      lastTopoUpdatedAt = Date.now();
      error = '';
      if (isPrivateIp(w.ipv4)) publicIp = await getPublicIp();
    } catch {
      error = 'Could not read status from the router. Check the connection and try again.';
    } finally {
      loading = false;
    }
  }

  let lightPollCount = 0;

  async function refreshLight() {
    if (typeof document !== 'undefined' && document.hidden) return;
    lightPollCount++;
    const fullNodeScan = lightPollCount % 12 === 0;
    lightRefreshing = true;
    try {
      const [b, s, w, c, devs, h, dnsRes, blk, pMap, bwState, fleetSnap] = await Promise.all([
        fullNodeScan ? getBoard().catch(() => board) : Promise.resolve(board),
        getSysInfo(),
        getWan(),
        getClients(),
        getDevices().catch(() => []),
        getHardwareTelemetry().catch(() => hw),
        loadDnsAndRecords().catch(() => null),
        loadBlockedByMac().catch(() => blockedByMac),
        loadParental().catch(() => parentalByMac),
        loadBandwidthState().catch(() => ({ limits: bwByMac, flowOffloading: false })),
        collectFleetSnapshot({ refreshNodes: fullNodeScan }).catch(() => lastFleetSnap)
      ]);
      board = b; sys = s; wan = w; clients = c; hw = h; diag = wifiDiag;
      blockedByMac = blk; parentalByMac = pMap; bwByMac = bwState.limits;
      applyFleetSnap(fleetSnap);
      if (dnsRes) dnsCfg = dnsRes.dns;
      updateWanRate(devs, w.device);
      updatePortActivity(h.ports);
      lastTopoUpdatedAt = Date.now();
    } catch { /* keep last good values */ }
    finally { lightRefreshing = false; }
  }

  async function manualRefresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const [b, s, w, c, r, h, devs, dnsRes, blk, pMap, bwState, fleetSnap] = await Promise.all([
        getBoard().catch(() => board),
        getSysInfo(),
        getWan(),
        getClients(),
        loadWireless().catch(() => radios),
        getHardwareTelemetry().catch(() => hw),
        getDevices().catch(() => []),
        loadDnsAndRecords().catch(() => null),
        loadBlockedByMac().catch(() => blockedByMac),
        loadParental().catch(() => parentalByMac),
        loadBandwidthState().catch(() => ({ limits: bwByMac, flowOffloading: false })),
        collectFleetSnapshot({ refreshNodes: true }).catch(() => null)
      ]);
      board = b; sys = s; wan = w; clients = c; radios = r; hw = h; diag = wifiDiag;
      blockedByMac = blk; parentalByMac = pMap; bwByMac = bwState.limits;
      applyFleetSnap(fleetSnap);
      if (dnsRes) dnsCfg = dnsRes.dns;
      updateWanRate(devs, w.device);
      updatePortActivity(h.ports);
      lastTopoUpdatedAt = Date.now();
      if (expandedBand && expandedBand !== 'beacons' && !clients.some((x) => x.band === expandedBand)) expandedBand = null;
    } catch {
      toast('Could not refresh topology', 'error');
    } finally {
      refreshing = false;
    }
  }

  let mounted = false;
  let seenTick = $deviceConfigTick;
  onMount(() => {
    mounted = true;
    seenTick = $deviceConfigTick;
    loadAll().then(() => setTimeout(refreshLight, 1100));
    timer = setInterval(refreshLight, 5000);
  });
  onDestroy(() => clearInterval(timer));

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
      ? [{ kind: 'beacons' as const, key: 'beacons' as Band | 'beacons', label: 'Beacons', color: '#0284c7', count: fleetBeacons.length }]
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
    <div class="breadcrumb">Overview</div>
    <h1>Network Map</h1>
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
        <span class="chip mono" style="margin:0">{wan?.device || 'wan'}</span>
      </div>
      <div class="hcard-split">
        <div class="hcard-stat down">
          <div class="sk">Download</div>
          <div class="sv mono">{wanDownMbps != null ? wanDownMbps.toFixed(1) : '—'}<small>Mbps</small></div>
        </div>
        <div class="hcard-stat up">
          <div class="sk">Upload</div>
          <div class="sv mono">{wanUpMbps != null ? wanUpMbps.toFixed(1) : '—'}<small>Mbps</small></div>
        </div>
      </div>
      <div class="hcard-foot">
        <span class="hcard-sub mono">
          {latestSpeedTest
            ? `Last test: ${Math.round(latestSpeedTest.downMbps)}/${Math.round(latestSpeedTest.upMbps)} Mbps`
            : 'Live throughput · Speed & Uptime log'}
        </span>
        <span class="hcard-chev" aria-hidden="true">›</span>
      </div>
    </button>

    <div
      class="hcard"
      role="button"
      tabindex="0"
      on:click={onSecurityClick}
      on:keydown={onSecurityKeydown}
    >
      <div class="hcard-top">
        <div class="hcard-id">
          <span class="hcard-ic tone-warn"><Icon name="i-shield" size={18} /></span>
          <span class="hcard-title">Security</span>
        </div>
        <span class="statechip st-ok">fw4 active</span>
      </div>
      <div>
        {#if hw.conntrackCount != null}
          <div class="hcard-hero">
            <span class="hero-main">{hw.conntrackCount}</span>
            <small>{hw.conntrackMax ? `/ ${hw.conntrackMax} Sessions` : 'Active Sessions'}</small>
            <Help text="Active firewall and NAT network sessions currently tracked by the router. One device can open many sessions at once — this is not your connected device count." />
          </div>
          {#if conntrackPct != null}
            <div class="mbar" style="margin-top:8px"><i class={meterTone(conntrackPct)} style="width:{conntrackPct}%"></i></div>
          {/if}
        {:else}
          <div class="hcard-hero">
            <span class="hero-main">Protected</span>
            <small>nftables fw4</small>
          </div>
        {/if}
      </div>
      <div class="hcard-foot">
        <div class="hcard-chips">
          {#if flagSummary.blocked}<span class="statechip st-paused">{flagSummary.blocked} blocked</span>{/if}
          {#if flagSummary.paused}<span class="statechip st-paused">{flagSummary.paused} paused</span>{/if}
          {#if flagSummary.scheduled}<span class="statechip st-sched">{flagSummary.scheduled} parental</span>{/if}
          {#if flagSummary.limited}<span class="statechip st-sched">{flagSummary.limited} limited</span>{/if}
          {#if !flagSummary.restrictedDevices}<span class="hcard-sub">Firewall, parental &amp; protection</span>{/if}
        </div>
        <span class="hcard-chev" aria-hidden="true">›</span>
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
            <span class="ml">Flash</span>
            <div class="mbar"><i class={meterTone(sys.storageUsedPct)} style="width:{sys.storageUsedPct}%"></i></div>
            <span class="mv mono">{sys.storageUsedPct}%</span>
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

  <!-- Hardware & Port Strip -->
  {#if sortedPorts.length}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>Physical Ports <span class="cnt-pill">{sortedPorts.filter((p) => p.up).length} / {sortedPorts.length}</span></h2></div>
      <div class="panel-b" style="padding:16px 20px">
        <div class="port-rack">
          {#each sortedPorts as p}
            {@const tier = portTier(p.up, p.speedMbps)}
            {@const spd = portSpeedLabel(p.up, p.speedMbps)}
            {@const pTitle = formatPortTitle(p.name)}
            {@const wanFlag = isWanPort(p.name)}
            <button
              type="button"
              class="port-jack {tier.cls}"
              class:up={p.up}
              class:active={portTrafficActive[p.name]}
              class:sel={selectedPort === p.name}
              aria-expanded={selectedPort === p.name}
              on:click={() => { selectedPort = selectedPort === p.name ? null : p.name; }}
              title="{pTitle}: {p.up ? `Connected${spd ? ` (${spd})` : ''}` : 'Disconnected'} — click for MAC"
              aria-label="{pTitle}: {p.up ? `Connected${spd ? ` at ${spd}` : ''}` : 'Disconnected'}"
            >
              <div class="port-leds" aria-hidden="true">
                <span class="pled pled-link"></span>
                <span class="pled pled-act"></span>
              </div>
              <svg class="port-socket" viewBox="0 0 46 40" aria-hidden="true">
                <rect x="2" y="2" width="42" height="36" rx="7" fill="var(--bg)" stroke="currentColor" stroke-width="2" />
                {#each [11, 15.8, 20.6, 25.4, 30.2, 35] as px}
                  <rect x={px} y="6" width="2.2" height="8" rx="1" fill={p.up ? '#c89b4b' : 'var(--line)'} />
                {/each}
                <rect x="11" y="21" width="24" height="11" rx="2.5" fill="var(--panel-2)" stroke="var(--line)" stroke-width="1" />
              </svg>
              <div class="port-bars" aria-hidden="true">
                {#each [0, 1, 2, 3, 4] as bi}
                  <i class:on={bi < tier.bars} style="height:{3.5 + bi * 1.5}px"></i>
                {/each}
              </div>
              <div class="port-lbl mono">
                <span class="pname" class:is-wan={wanFlag}>{pTitle}</span>
                {#if spd}<span class="pspd">{spd}</span>{/if}
              </div>
            </button>
          {/each}
        </div>
        {#if selectedPortInfo}
          {@const sp = selectedPortInfo}
          {@const spSpd = portSpeedLabel(sp.up, sp.speedMbps)}
          {@const spTier = portTier(sp.up, sp.speedMbps)}
          <div class="port-detail" role="region" aria-label="{formatPortTitle(sp.name)} details">
            <div class="port-detail-head">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <b>{formatPortTitle(sp.name)}</b>
                <span class="hint mono">({sp.name})</span>
                <span class="statechip {sp.up ? `port-tier ${spTier.cls}` : 'st-paused'}">{sp.up ? (spSpd ? `${spSpd} · Connected` : 'Connected') : 'Disconnected'}</span>
              </div>
              <button class="btn sm ghost" type="button" style="min-width:auto;height:28px;padding:0 10px" on:click={() => (selectedPort = null)}>Close</button>
            </div>
            <div class="kv"><span class="l">Port MAC address</span><span class="r mono">{sp.mac || '—'}</span></div>
            {#if !isWanPort(sp.name)}
              <div class="kv">
                <span class="l">Connected device MAC{sp.learnedMacs.length > 1 ? 's' : ''}</span>
                <span class="r mono" style="flex-direction:column;align-items:flex-end;gap:2px">
                  {#if sp.learnedMacs.length}
                    {#each sp.learnedMacs as lm}<span>{clientLabelForMac(lm)}</span>{/each}
                  {:else}
                    <span class="hint">{sp.up ? 'None learned yet' : 'Port disconnected'}</span>
                  {/if}
                </span>
              </div>
            {/if}
          </div>
        {/if}
      </div>
    </div>
  {/if}

  <div class="grid map-grid">
    <div class="panel">
      <div class="panel-h" style="flex-wrap:wrap;gap:8px">
        <h2>Topology</h2>
        <span class="sub">{wan?.device || 'wan'}</span>
        <div style="display:flex;align-items:center;gap:8px;margin-left:auto">
          <AutoRefreshBadge
            intervalLabel="5s"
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
                stroke={isWifiBackhaul ? '#f59e0b' : '#16a34a'}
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
              {@const bColor = b.mode === 'monitor' ? '#c77414' : '#1f9d55'}
              {@const bLink = b.backhaul === 'wireless' ? (b.signal != null ? `Wireless (${b.signal} dBm)` : 'Wireless') : (formatPortSpeed(b.linkSpeedMbps) || 'Wired')}
              <g class="node" class:sel={selected === `beacon:${b.ip}`} role="button" tabindex="0"
                 aria-label={`${b.name} (${b.mode === 'monitor' ? 'Monitored AP' : 'Adopted AP'}) — ${b.clientCount} devices`}
                 on:click={() => { selected = `beacon:${b.ip}`; }}
                 on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = `beacon:${b.ip}`; } }}>
                <circle class="nbg" cx={dx} cy={dy} r="24" style="stroke:{bColor}" />
                <use href="#d-router" x={dx - 13} y={dy - 13} width="26" height="26" color={bColor} />
                <circle cx={dx + 18} cy={dy - 17} r="10" fill="#2e6be6" />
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
          <span><i class="lg" style="background:#f59e0b"></i> 2.4 GHz</span>
          <span><i class="lg" style="background:#16a34a"></i> Wired</span>
          {#if fleetBeacons.length}
            <span><i class="lg" style="background:#0284c7"></i> Beacons</span>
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
              <div class="ro-row"><span class="ro-tag">Public IP</span><span class="ro-val mono">{publicIp ?? '—'}</span></div>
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
            <button class="btn sm" type="button" on:click={() => go('speedlog')}>Downtime &amp; Speed Log ›</button>
          </div>
        {:else if selClient}
          {@const macKey = selClient.mac.toUpperCase()}
          {@const ap = apInfoFor(selClient.mac)}
          {@const badges = getDeviceStatusBadges({ blocked: blockedByMac[macKey], parental: parentalByMac[macKey], bandwidth: bwByMac[macKey] })}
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
            {@const badges = getDeviceStatusBadges({ blocked: blockedByMac[macKey], parental: parentalByMac[macKey], bandwidth: bwByMac[macKey] })}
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
                <span class="chip {apRoleCls(ap?.apIp || lastFleetSnap?.gatewayIp || 'gateway')}" style="margin:0">{ap?.apName || gatewayApLabel}</span>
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
  .topo-refresh-ic { display: inline-flex; align-items: center; justify-content: center; }
  .topo-refresh-ic.spinning { animation: spin .7s linear infinite; }
  @media (prefers-reduced-motion: reduce) {
    .topo-refresh-ic.spinning { animation-duration: 1.5s; }
  }
</style>
