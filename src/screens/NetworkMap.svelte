<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import InternetGraph from '../components/InternetGraph.svelte';
  import { pushLiveSample } from '../lib/wanHistory';
  import {
    getBoard, getSysInfo, getWan, getClients, getDevices, getHardwareTelemetry,
    formatUptime, formatBytes, isPrivateIp, getPublicIp, wifiDiag, bandName, bandStroke, bandClass,
    type BoardInfo, type SysInfo, type WanStatus, type Client, type Band, type HardwareTelemetry
  } from '../lib/net';
  import { loadWireless, type WifiRadio } from '../lib/wireless';
  import { loadDnsAndRecords, type DnsCfg } from '../lib/lan';
  import { loadBlockedByMac, getDeviceStatusBadges, countDeviceControlFlags } from '../lib/devices';
  import { loadParental, type ParentalRule } from '../lib/parental';
  import { loadBandwidthState, type BandwidthLimit } from '../lib/bandwidth';
  import { summarizeDowntime, type SpeedTestResult, type WanEvent } from '../lib/monitor';
  import { call } from '../lib/ubus';
  import { formatSubnetRange } from '../lib/validate';
  import { go, inspectedDeviceMac, deviceConfigTick } from '../lib/stores';
  import { toast } from '../lib/toast';

  let loading = true;
  let refreshing = false;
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
  let expandedBand: Band | null = null;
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
  let liveTick = 0;
  let monitorAvailable = false;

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
      pushLiveSample(wanDownMbps, wanUpMbps);
      liveTick += 1;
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
      const [c, blk, pMap, bwState] = await Promise.all([
        getClients().catch(() => clients),
        loadBlockedByMac().catch(() => ({} as Record<string, boolean>)),
        loadParental().catch(() => ({} as Record<string, ParentalRule>)),
        loadBandwidthState().catch(() => ({ limits: {} as Record<string, BandwidthLimit>, flowOffloading: false }))
      ]);
      clients = c;
      blockedByMac = blk;
      parentalByMac = pMap;
      bwByMac = bwState.limits;
    } catch { /* ignore */ }
  }

  async function loadAll() {
    try {
      const [b, s, w, c, r, h, devs, dnsRes, blk, pMap, bwState, monSt] = await Promise.all([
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
        call<any>('flux.monitor', 'status', {}, { retries: 0 }).catch(() => null)
      ]);
      board = b; sys = s; wan = w; clients = c; radios = r; hw = h; diag = wifiDiag;
      blockedByMac = blk; parentalByMac = pMap; bwByMac = bwState.limits;
      if (monSt?.available) {
        monitorAvailable = true;
        wanEvents = Array.isArray(monSt.events) ? monSt.events : [];
        latestSpeedTest = Array.isArray(monSt.results) && monSt.results.length ? monSt.results[0] : null;
      }
      if (dnsRes) dnsCfg = dnsRes.dns;
      updateWanRate(devs, w.device);
      updatePortActivity(h.ports);
      error = '';
      if (isPrivateIp(w.ipv4)) publicIp = await getPublicIp();
    } catch {
      error = 'Could not read status from the router. Check the connection and try again.';
    } finally {
      loading = false;
    }
  }

  async function refreshLight() {
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
      const [s, w, c, devs, h, dnsRes, blk, pMap, bwState] = await Promise.all([
        getSysInfo(),
        getWan(),
        getClients(),
        getDevices().catch(() => []),
        getHardwareTelemetry().catch(() => hw),
        loadDnsAndRecords().catch(() => null),
        loadBlockedByMac().catch(() => blockedByMac),
        loadParental().catch(() => parentalByMac),
        loadBandwidthState().catch(() => ({ limits: bwByMac, flowOffloading: false }))
      ]);
      sys = s; wan = w; clients = c; hw = h; diag = wifiDiag;
      blockedByMac = blk; parentalByMac = pMap; bwByMac = bwState.limits;
      if (dnsRes) dnsCfg = dnsRes.dns;
      updateWanRate(devs, w.device);
      updatePortActivity(h.ports);
    } catch { /* keep last good values */ }
  }

  async function manualRefresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const [s, w, c, r, h, devs, dnsRes, blk, pMap, bwState] = await Promise.all([
        getSysInfo(),
        getWan(),
        getClients(),
        loadWireless().catch(() => radios),
        getHardwareTelemetry().catch(() => hw),
        getDevices().catch(() => []),
        loadDnsAndRecords().catch(() => null),
        loadBlockedByMac().catch(() => blockedByMac),
        loadParental().catch(() => parentalByMac),
        loadBandwidthState().catch(() => ({ limits: bwByMac, flowOffloading: false }))
      ]);
      sys = s; wan = w; clients = c; radios = r; hw = h; diag = wifiDiag;
      blockedByMac = blk; parentalByMac = pMap; bwByMac = bwState.limits;
      if (dnsRes) dnsCfg = dnsRes.dns;
      updateWanRate(devs, w.device);
      updatePortActivity(h.ports);
      if (expandedBand && !clients.some((x) => x.band === expandedBand)) expandedBand = null;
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
    void refreshControlFlags();
  }

  // ---- topology geometry ----
  const VW = 800, RX = 400, Y = 355;
  const BAND_ORDER: Band[] = ['5', '24', '6', 'wired', '?'];
  const HUB_SPREAD = 660, DEV_SPREAD = 720, DEV_PER_ROW = 8, ROW_GAP = 100;

  $: groups = BAND_ORDER
    .map((band) => ({ band, items: clients.filter((c) => c.band === band) }))
    .filter((g) => g.items.length > 0);
  $: if (expandedBand && !groups.some((g) => g.band === expandedBand)) expandedBand = null;
  $: expandedItems = expandedBand ? clients.filter((c) => c.band === expandedBand) : [];
  $: expandedHubIdx = expandedBand ? groups.findIndex((g) => g.band === expandedBand) : -1;
  $: expandedHubX = expandedHubIdx >= 0 ? hubX(expandedHubIdx, groups.length) : RX;
  $: expandedRows = Math.ceil(expandedItems.length / DEV_PER_ROW) || 0;
  $: svgH = 425 + (expandedBand ? 135 + Math.max(0, expandedRows - 1) * ROW_GAP : 0);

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
  function devY(i: number) { return Y + 150 + Math.floor(i / DEV_PER_ROW) * ROW_GAP; }
  function toggleBand(b: Band) { expandedBand = expandedBand === b ? null : b; }
  function bars(sig: number) { return [1, 2, 3, 4].map((n) => n <= sig); }
  const selectedClient = () => clients.find((c) => c.id === selected) || null;

  $: activeRadios = radios.filter((r) => !r.disabled);
  $: primarySsid = activeRadios[0]?.ssid || radios[0]?.ssid || 'Not configured';
  $: extraSsidsCount = Math.max(0, new Set(activeRadios.map((r) => r.ssid).filter(Boolean)).size - 1);
  $: wifiClientsCount = clients.filter((c) => c.band === '24' || c.band === '5' || c.band === '6').length;
  $: wiredClientsCount = clients.filter((c) => c.band === 'wired').length;
  $: otherClientsCount = Math.max(0, clients.length - wifiClientsCount - wiredClientsCount);
  $: flagSummary = countDeviceControlFlags({ blockedByMac, parentalByMac, bwByMac });
  $: downtimeSummary = summarizeDowntime(wanEvents);
  $: lanPortsUp = sortedPorts.filter((p) => p.up && !isWanPort(p.name)).length;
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
        return c.name.toLowerCase().includes(q) || c.ip.toLowerCase().includes(q) || c.mac.toLowerCase().includes(q);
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
    <p style="color:var(--crit-ink);margin:0 0 14px">{error}</p>
    <button class="btn primary" on:click={() => { loading = true; loadAll(); }}>Retry</button>
  </div></div>
{:else}
  <div class="dash">
  <!-- Summary column (console layout): the 6 status cards, stacked -->
  <aside class="dash-side" aria-label="Router summary">
  <section class="gw-panel" aria-label="Gateway">
    <div class="gw-head">
      <svg class="gw-dev" width="44" height="16" viewBox="0 0 44 16" aria-hidden="true"><rect x="0.5" y="0.5" width="43" height="15" rx="4" /><rect class="slot" x="17" y="6" width="10" height="4" rx="2" /></svg>
      <span class="gw-name">{board?.model || 'Router'}</span>
      <button class="gw-icbtn" type="button" aria-label="System &amp; admin" title="System &amp; admin" on:click={() => go('admin')}><Icon name="i-admin" size={15} /></button>
    </div>
    <div class="gw-chain" role="img" aria-label="{wan?.up ? 1 : 0} WAN up, {lanPortsUp} LAN ports linked, {activeRadios.length} Wi-Fi radios, {clients.length} clients">
      <Icon name="i-wan" size={15} /><b class="mono">{wan?.up ? 1 : 0}</b><i class="solid"></i>
      <Icon name="i-switch" size={15} /><b class="mono">{lanPortsUp}</b><i></i>
      <Icon name="i-wifi" size={15} /><b class="mono">{activeRadios.length}</b><i></i>
      <Icon name="i-clients" size={15} /><b class="mono">{clients.length}</b>
    </div>
    <dl class="gw-kv">
      <dt>Firmware</dt><dd title={board?.firmware || ''}>{board?.firmware || '—'}</dd>
      <dt>System Uptime</dt><dd class="mono">{formatUptime(sys?.uptimeSec ?? 0)}</dd>
      {#if hw.tempC != null}<dt>Temperature</dt><dd class="mono">{hw.tempC} °C</dd>{/if}
      <dt>CPU</dt><dd class="mono {meterTone(sys?.cpuUsedPct)}">{sys?.cpuUsedPct != null ? `${sys.cpuUsedPct}%` : sys?.load1 != null ? `load ${sys.load1.toFixed(2)}` : '—'}</dd>
      <dt>Memory</dt><dd class="mono {meterTone(sys?.memUsedPct)}">{sys?.memUsedPct ?? 0}%</dd>
      {#if sys?.storageTotalKb != null && sys?.storageFreeKb != null}
        <dt>Flash</dt><dd class="mono {meterTone(sys?.storageUsedPct)}">{formatBytes(sys.storageFreeKb * 1024)} free</dd>
      {/if}
    </dl>

    <button class="gw-sec" type="button" on:click={() => go('wan')}>
      <span>Internet</span>
      <span class="gw-state {wan?.up ? 'ok' : 'bad'}"><i></i>{wan?.up ? 'Online' : 'Offline'}</span>
    </button>
    <dl class="gw-kv">
      {#if wan?.up}
        <dt>Public IP</dt><dd class="mono">{isPrivateIp(wan?.ipv4) ? (publicIp ?? '—') : (wan?.ipv4 ?? '—')}</dd>
        {#if wan?.ipv4}<dt>WAN IP</dt><dd class="mono">{#if isPrivateIp(wan.ipv4)}<span class="gw-tag">CGNAT</span>{/if}{wan.ipv4}</dd>{/if}
      {/if}
      {#if wan?.gateway}<dt>Gateway</dt><dd class="mono">{wan.gateway}</dd>{/if}
      <dt>Connection</dt><dd class="mono">{[wan?.device, wan?.proto].filter(Boolean).join(' · ') || '—'}</dd>
      {#if wan?.uptimeSec}<dt>WAN Uptime</dt><dd class="mono">{formatUptime(wan.uptimeSec)}</dd>{/if}
      <dt>Outages</dt><dd class="mono">{downtimeSummary.outageCount}</dd>
      <dt>Throughput</dt><dd class="mono"><span class="rx">↓ {wanDownMbps != null ? wanDownMbps.toFixed(1) : '—'}</span> <span class="tx">↑ {wanUpMbps != null ? wanUpMbps.toFixed(1) : '—'}</span> <span class="u">Mbps</span></dd>
      {#if latestSpeedTest}<dt>Speed Test</dt><dd class="mono">{Math.round(latestSpeedTest.downMbps)} / {Math.round(latestSpeedTest.upMbps)} Mbps</dd>{/if}
    </dl>
    <div class="gw-actions">
      <button class="gw-out" type="button" on:click={() => go('speedlog')}><Icon name="i-qos" size={14} />Speed Test</button>
      <button class="gw-out" type="button" on:click={() => go('doctor')}><Icon name="i-diag" size={14} />Network Doctor</button>
    </div>
  </section>

  <section class="gw-panel" aria-label="Network summary">
    <button class="gw-sec first" type="button" on:click={() => go('wireless')}>
      <span>Wi-Fi</span>
      {#if radios.length}
        <span class="gw-state {activeRadios.length ? 'ok' : 'warn'}"><i></i>{activeRadios.length}/{radios.length} radios</span>
      {:else}
        <span class="gw-state"><i></i>Not available</span>
      {/if}
    </button>
    <dl class="gw-kv">
      {#each activeRadios as r}<dt>{r.bandLabel}</dt><dd>{r.ssid || '—'} <span class="u mono">ch {r.channel}</span></dd>{/each}
      {#if !radios.length}<dt>Radios</dt><dd>No Wi-Fi hardware</dd>{:else if !activeRadios.length}<dt>Radios</dt><dd>None active</dd>{/if}
    </dl>

    <button class="gw-sec" type="button" on:click={() => go('devices')}>
      <span>Devices</span>
      <span class="gw-state ok"><i></i>{clients.length} online</span>
    </button>
    <dl class="gw-kv">
      <dt>Wi-Fi</dt><dd class="mono">{wifiClientsCount}</dd>
      <dt>Wired</dt><dd class="mono">{wiredClientsCount}</dd>
      {#if otherClientsCount > 0}<dt>Other <Help text="Devices seen on the network (DHCP lease or ARP entry) whose connection type the router could not tell: no Wi-Fi association and no switch/bridge port match." /></dt><dd class="mono">{otherClientsCount}</dd>{/if}
      {#if flagSummary.restrictedDevices > 0}<dt>With rules</dt><dd class="mono">{flagSummary.restrictedDevices}</dd>{/if}
    </dl>

    <button class="gw-sec" type="button" on:click={() => go('firewall')}>
      <span>Security</span>
      <span class="gw-state ok"><i></i>fw4 active</span>
    </button>
    <dl class="gw-kv">
      {#if hw.conntrackCount != null}
        <dt>Sessions <Help text="Active firewall and NAT network sessions currently tracked by the router. One device can open many sessions at once — this is not your connected device count." /></dt>
        <dd class="mono {meterTone(conntrackPct)}">{hw.conntrackCount}{hw.conntrackMax ? ` / ${hw.conntrackMax}` : ''}</dd>
      {/if}
      {#if flagSummary.blocked}<dt>Blocked</dt><dd class="mono">{flagSummary.blocked}</dd>{/if}
      {#if flagSummary.paused}<dt>Paused</dt><dd class="mono">{flagSummary.paused}</dd>{/if}
      {#if flagSummary.scheduled}<dt>Parental</dt><dd class="mono">{flagSummary.scheduled}</dd>{/if}
      {#if flagSummary.limited}<dt>Limited</dt><dd class="mono">{flagSummary.limited}</dd>{/if}
    </dl>
  </section>
  </aside>

  <div class="dash-main">
  <InternetGraph wanDevice={wan?.device ?? ''} events={wanEvents} {liveTick} {monitorAvailable} />

  <!-- Hardware & Port Strip -->
  {#if sortedPorts.length}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>Physical Ports</h2><span class="sub">{sortedPorts.filter((p) => p.up).length} active</span></div>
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
      <div class="panel-h">
        <h2>Topology</h2>
        <span class="sub">{wan?.device || 'wan'}</span>
        <button
          class="btn icon-only ghost"
          type="button"
          aria-label="Refresh topology"
          title="Refresh topology"
          disabled={refreshing}
          on:click={manualRefresh}
        >
          <span class="topo-refresh-ic" class:spinning={refreshing}>
            <Icon name="i-refresh" size={16} />
          </span>
        </button>
      </div>
      <div class="mapwrap">
        <svg class="topo" viewBox="0 0 {VW} {svgH}" role="img" aria-label="Network topology">
          <line class="link ilink" x1="400" y1="94" x2="400" y2="165" stroke-width="2.5" />
          {#each groups as g, i (g.band)}
            <path class="link" d={`M400,245 C400,295 ${hubX(i, groups.length)},295 ${hubX(i, groups.length)},${Y - 30}`} stroke={bandStroke[g.band]} stroke-width="2.5" />
          {/each}
          {#if expandedBand && expandedHubIdx >= 0}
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
          {#each groups as g, i (g.band)}
            <g class="node" class:sel={expandedBand === g.band} role="button" tabindex="0"
               aria-label={`${bandName[g.band]} — ${g.items.length} devices`} aria-pressed={expandedBand === g.band}
               on:click={() => toggleBand(g.band)}
               on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBand(g.band); } }}>
              <circle class="nbg hub" cx={hubX(i, groups.length)} cy={Y} r="30" style="--band:{bandStroke[g.band]}" />
              <text x={hubX(i, groups.length)} y={Y + 6} text-anchor="middle" font-size="18" font-weight="700" fill={bandStroke[g.band]}>{g.items.length}</text>
              <text class="nlabel" x={hubX(i, groups.length)} y={Y + 47} text-anchor="middle" font-size="11">{bandName[g.band]}</text>
            </g>
          {/each}
          {#if expandedBand}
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
          <span>{expandedBand ? 'Tap a hub to collapse' : 'Tap a hub to expand'}</span>
        </div>
      </div>
    </div>

    <div class="panel detail">
      <div class="panel-h">
        <h2>{selected === 'router' ? 'This Router' : selected === 'internet' ? 'Internet' : 'Device'}</h2>
        {#if selected === 'router' || selected === 'internet'}
          <span class="statechip {wan?.up ? 'st-ok' : 'st-paused'}" style="margin-left:auto">{wan?.up ? 'Connected' : 'Disconnected'}</span>
        {:else if selectedClient()}
          <span class="statechip st-ok" style="margin-left:auto">Online</span>
        {/if}
      </div>
      <div class="panel-b">
        {#if selected === 'router'}
          <div class="big"><div class="devicon"><Icon name="d-router" size={24} /></div><div style="min-width:0"><b>{board?.model ?? 'Router'}</b><div class="m mono">{board?.hostname ?? 'openwrt'}</div></div></div>
          <div class="ro-box" style="width:100%">
            <div class="ro-row"><span class="ro-tag">Firmware</span><span class="ro-val mono">{board?.firmware ?? '—'}</span></div>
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
        {:else if selectedClient()}
          {@const c = selectedClient()}
          {@const macKey = c!.mac.toUpperCase()}
          {@const badges = getDeviceStatusBadges({ blocked: blockedByMac[macKey], parental: parentalByMac[macKey], bandwidth: bwByMac[macKey] })}
          <div class="big"><div class="devicon"><Icon name={c!.kind} size={24} /></div><div><b>{c!.name}</b><div class="m mono">{c!.mac}</div></div></div>
          <div class="ro-box" style="width:100%">
            <div class="ro-row"><span class="ro-tag">Connection</span><span class="ro-val"><span class="bandchip {bandClass[c!.band]}">{bandName[c!.band]}</span></span></div>
            <div class="ro-row"><span class="ro-tag">IP address</span><span class="ro-val mono">{c!.ip}</span></div>
            <div class="ro-row"><span class="ro-tag">Signal</span><span class="ro-val"><span class="sig">{#each bars(c!.signal) as on, bi}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}</span></span></div>
            {#if badges.length}
              <div class="ro-row">
                <span class="ro-tag">Controls</span>
                <span class="ro-val" style="display:flex;gap:5px;flex-wrap:wrap">
                  {#each badges as b}<span class="statechip {b.cls}" title={b.title}>{b.text}</span>{/each}
                </span>
              </div>
            {/if}
          </div>
          <button class="btn primary" style="width:100%;justify-content:center;margin-top:12px" on:click={() => inspectedDeviceMac.set(c!.mac)}>Manage device</button>
        {:else}
          <p class="hint">Select a device on the map.</p>
        {/if}
      </div>
    </div>
  </div>

  <div class="panel" style="margin-top:18px">
    <div class="panel-h">
      <h2>Connected Devices</h2>
      <input class="tsearch" type="search" placeholder="Search name, IP, or MAC…" bind:value={query} aria-label="Search connected devices" />
      <span class="sub">{filtered.length} of {clients.length} devices</span>
    </div>
    <div style="overflow-x:auto">
      <table class="clients">
        <thead><tr><th>Device</th><th>IP Address</th><th>Connection</th><th>Signal</th></tr></thead>
        <tbody>
          {#each filtered as c}
            {@const macKey = c.mac.toUpperCase()}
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
              <td class="mono">{c.ip}</td>
              <td><span class="bandchip {bandClass[c.band]}">{bandName[c.band]}</span></td>
              <td><span class="sig">{#each bars(c.signal) as on, bi}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}</span></td>
            </tr>
          {/each}
          {#if !clients.length}
            <tr><td colspan="4" style="color:var(--muted);padding:22px">No connected devices seen yet.</td></tr>
          {:else if !filtered.length}
            <tr><td colspan="4" style="color:var(--muted);padding:22px">No devices match “{query}”.</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>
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
