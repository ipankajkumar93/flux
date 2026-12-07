<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    getBoard, getSysInfo, getWan, getClients, getDevices, getHardwareTelemetry,
    formatUptime, formatBytes, formatPortSpeed, isPrivateIp, getPublicIp, wifiDiag, bandName, bandStroke, bandClass,
    type BoardInfo, type SysInfo, type WanStatus, type Client, type Band, type HardwareTelemetry
  } from '../lib/net';
  import { loadWireless, type WifiRadio } from '../lib/wireless';
  import { go, inspectedDeviceMac } from '../lib/stores';
  import { toast } from '../lib/toast';

  let loading = true;
  let refreshing = false;
  let error = '';
  let board: BoardInfo | null = null;
  let sys: SysInfo | null = null;
  let wan: WanStatus | null = null;
  let clients: Client[] = [];
  let radios: WifiRadio[] = [];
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

  async function loadAll() {
    try {
      const [b, s, w, c, r, h, devs] = await Promise.all([
        getBoard(),
        getSysInfo(),
        getWan(),
        getClients(),
        loadWireless().catch(() => [] as WifiRadio[]),
        getHardwareTelemetry().catch(() => ({ ports: [], conntrackCount: null, conntrackMax: null, tempC: null })),
        getDevices().catch(() => [])
      ]);
      board = b; sys = s; wan = w; clients = c; radios = r; hw = h; diag = wifiDiag;
      updateWanRate(devs, w.device);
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
      const [s, w, c, devs, h] = await Promise.all([
        getSysInfo(),
        getWan(),
        getClients(),
        getDevices().catch(() => []),
        getHardwareTelemetry().catch(() => hw)
      ]);
      sys = s; wan = w; clients = c; hw = h; diag = wifiDiag;
      updateWanRate(devs, w.device);
    } catch { /* keep last good values */ }
  }

  async function manualRefresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      const [s, w, c, r, h, devs] = await Promise.all([
        getSysInfo(),
        getWan(),
        getClients(),
        loadWireless().catch(() => radios),
        getHardwareTelemetry().catch(() => hw),
        getDevices().catch(() => [])
      ]);
      sys = s; wan = w; clients = c; radios = r; hw = h; diag = wifiDiag;
      updateWanRate(devs, w.device);
      if (expandedBand && !clients.some((x) => x.band === expandedBand)) expandedBand = null;
    } catch {
      toast('Could not refresh topology', 'error');
    } finally {
      refreshing = false;
    }
  }

  onMount(() => {
    loadAll().then(() => setTimeout(refreshLight, 1100));
    timer = setInterval(refreshLight, 5000);
  });
  onDestroy(() => clearInterval(timer));

  // ---- topology geometry ----
  const VW = 800, RX = 400, Y = 355;
  const BAND_ORDER: Band[] = ['5', '24', '6', 'wired', '?'];
  const HUB_SPREAD = 660, DEV_SPREAD = 720, DEV_PER_ROW = 8, ROW_GAP = 100;

  $: groups = BAND_ORDER
    .map((band) => ({ band, items: clients.filter((c) => c.band === band) }))
    .filter((g) => g.items.length > 0);
  $: expandedItems = expandedBand ? clients.filter((c) => c.band === expandedBand) : [];
  $: expandedRows = Math.ceil(expandedItems.length / DEV_PER_ROW) || 0;
  $: svgH = 425 + (expandedBand ? 135 + Math.max(0, expandedRows - 1) * ROW_GAP : 0);

  function spreadX(i: number, n: number, spread: number) {
    return n <= 1 ? RX : RX - spread / 2 + (spread / (n - 1)) * i;
  }
  function hubX(i: number, n: number) { return spreadX(i, n, HUB_SPREAD); }
  function devX(i: number) {
    const col = i % DEV_PER_ROW;
    const row = Math.floor(i / DEV_PER_ROW);
    const len = Math.min(DEV_PER_ROW, expandedItems.length - row * DEV_PER_ROW);
    return spreadX(col, len, DEV_SPREAD);
  }
  function devY(i: number) { return Y + 150 + Math.floor(i / DEV_PER_ROW) * ROW_GAP; }
  function toggleBand(b: Band) { expandedBand = expandedBand === b ? null : b; }
  function bars(sig: number) { return [1, 2, 3, 4].map((n) => n <= sig); }
  const selectedClient = () => clients.find((c) => c.id === selected) || null;

  $: activeRadios = radios.filter((r) => !r.disabled);
  $: primarySsid = activeRadios[0]?.ssid || radios[0]?.ssid || 'Not configured';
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
        <span class="hcard-ic"><Icon name="i-wan" size={19} /></span>
        <span class="statechip {wan?.up ? 'st-ok' : 'st-paused'}">{wan?.up ? 'Online' : 'Offline'}</span>
      </div>
      <div class="hcard-title">Internet</div>
      <div class="hcard-sub mono">{isPrivateIp(wan?.ipv4) ? (publicIp ?? wan?.ipv4) : (wan?.ipv4 ?? 'No IP')} · {wan?.proto || 'wan'}</div>
    </button>

    <button class="hcard" type="button" on:click={() => go('wireless')}>
      <div class="hcard-top">
        <span class="hcard-ic"><Icon name="i-wifi" size={19} /></span>
        <span class="statechip {activeRadios.length ? 'st-ok' : 'st-sched'}">{activeRadios.length}/{radios.length || 0} radios</span>
      </div>
      <div class="hcard-title">Wi-Fi</div>
      <div class="hcard-sub">{primarySsid} · {radios.map((r) => r.bandLabel).join(' / ') || 'Wired only'}</div>
    </button>

    <button class="hcard" type="button" on:click={() => go('devices')}>
      <div class="hcard-top">
        <span class="hcard-ic"><Icon name="i-clients" size={19} /></span>
        <span class="statechip st-ok">{clients.length} online</span>
      </div>
      <div class="hcard-title">Devices</div>
      <div class="hcard-sub">Manage fixed IPs, rename, pause internet, or Wake-on-LAN</div>
    </button>

    <button class="hcard" type="button" on:click={() => go('traffic')}>
      <div class="hcard-top">
        <span class="hcard-ic"><Icon name="i-qos" size={19} /></span>
        <span class="hint mono">{wanDownMbps != null ? `↓ ${wanDownMbps.toFixed(1)} Mbps` : 'Live'}</span>
      </div>
      <div class="hcard-title">Speed</div>
      <div class="hcard-sub">{wanUpMbps != null ? `↑ ${wanUpMbps.toFixed(1)} Mbps upload · View traffic & QoS` : 'Live interface throughput & Smart Queue'}</div>
    </button>

    <button class="hcard" type="button" on:click={() => go('firewall')}>
      <div class="hcard-top">
        <span class="hcard-ic"><Icon name="i-shield" size={19} /></span>
        <span class="hint mono">{hw.conntrackCount != null ? `${hw.conntrackCount} conns` : 'fw4 active'}</span>
      </div>
      <div class="hcard-title">Security</div>
      <div class="hcard-sub">Firewall zones, port forwarding, parental controls &amp; adblock</div>
    </button>

    <button class="hcard" type="button" on:click={() => go('admin')}>
      <div class="hcard-top">
        <span class="hcard-ic"><Icon name="i-admin" size={19} /></span>
        <span class="hint mono">{formatUptime(sys?.uptimeSec ?? 0)}</span>
      </div>
      <div class="hcard-title">System</div>
      <div class="hcard-sub">
        {#if sys?.cpuUsedPct != null}CPU {sys.cpuUsedPct}%{:else if sys?.load1 != null}Load {sys.load1.toFixed(2)}{:else}CPU —{/if} · RAM {sys?.memUsedPct ?? 0}%{hw.tempC != null ? ` · ${hw.tempC}°C` : ''}
      </div>
      {#if sys?.storageTotalKb != null && sys?.storageFreeKb != null}
        <div class="hcard-sub">
          Storage: {formatBytes((sys.storageUsedKb ?? 0) * 1024)} / {formatBytes(sys.storageTotalKb * 1024)} ({sys.storageUsedPct ?? 0}% · {formatBytes(sys.storageFreeKb * 1024)} free)
        </div>
      {/if}
    </button>
  </div>

  <!-- Hardware & Port Strip -->
  {#if hw.ports.length}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>Physical Ports</h2><span class="sub">{hw.ports.filter((p) => p.up).length} active</span></div>
      <div class="panel-b" style="padding:14px 20px">
        <div class="port-strip">
          {#each hw.ports as p}
            <div class="port-pill" class:up={p.up}>
              <span class="pdot"></span>
              <b class="mono">{p.name}</b>
              <span class="hint mono">{p.up ? (formatPortSpeed(p.speedMbps) || 'up') : 'down'}</span>
            </div>
          {/each}
        </div>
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
          {#each groups as g, i}
            <path class="link" d={`M400,245 C400,295 ${hubX(i, groups.length)},295 ${hubX(i, groups.length)},${Y - 30}`} stroke={bandStroke[g.band]} stroke-width="2.5" />
          {/each}
          {#each expandedItems as c, i}
            <path class="link" d={`M${hubX(groups.findIndex((g) => g.band === expandedBand), groups.length)},${Y + 58} C${hubX(groups.findIndex((g) => g.band === expandedBand), groups.length)},${Y + 100} ${devX(i)},${devY(i) - 58} ${devX(i)},${devY(i) - 24}`} stroke={bandStroke[c.band]} stroke-width="2" opacity="0.8" />
          {/each}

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
          {#each groups as g, i}
            <g class="node" class:sel={expandedBand === g.band} role="button" tabindex="0"
               aria-label={`${bandName[g.band]} — ${g.items.length} devices`} aria-pressed={expandedBand === g.band}
               on:click={() => toggleBand(g.band)}
               on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleBand(g.band); } }}>
              <circle class="nbg hub" cx={hubX(i, groups.length)} cy={Y} r="30" style="--band:{bandStroke[g.band]}" />
              <text x={hubX(i, groups.length)} y={Y + 6} text-anchor="middle" font-size="18" font-weight="700" fill={bandStroke[g.band]}>{g.items.length}</text>
              <text class="nlabel" x={hubX(i, groups.length)} y={Y + 47} text-anchor="middle" font-size="11">{bandName[g.band]}</text>
            </g>
          {/each}
          {#each expandedItems as c, i}
            <g class="node" class:sel={selected === c.id} role="button" tabindex="0" aria-label={c.name}
               on:click={() => { selected = c.id; inspectedDeviceMac.set(c.mac); }}
               on:keydown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = c.id; inspectedDeviceMac.set(c.mac); } }}>
              <circle class="nbg" cx={devX(i)} cy={devY(i)} r="24" />
              <use href={'#' + c.kind} x={devX(i) - 13} y={devY(i) - 13} width="26" height="26" color={bandStroke[c.band]} />
              <text class="nlabel" x={devX(i)} y={devY(i) + 38} text-anchor="middle" font-size="10.5">{c.name.split(' ')[0]}</text>
            </g>
          {/each}
        </svg>
        <div class="legend">
          <span><i class="lg" style="background:var(--accent)"></i> 5 GHz</span>
          <span><i class="lg" style="background:#f59e0b"></i> 2.4 GHz</span>
          <span><i class="lg" style="background:#16a34a"></i> Wired</span>
          <span style="opacity:.8">{expandedBand ? 'Tap a hub to collapse' : 'Tap a hub to expand'}</span>
        </div>
      </div>
    </div>

    <div class="panel detail">
      <div class="panel-h"><h2>{selected === 'router' ? 'This Router' : selected === 'internet' ? 'Internet' : 'Device'}</h2></div>
      <div class="panel-b">
        {#if selected === 'router'}
          <div class="big"><div class="devicon"><Icon name="d-router" size={24} /></div><div><b>{board?.model}</b><div class="m">{board?.hostname}</div></div></div>
          <div class="kv"><span class="l">Firmware</span><span class="r">{board?.firmware}</span></div>
          <div class="kv"><span class="l">WAN IP</span><span class="r">{wan?.ipv4 ?? '—'}</span></div>
          <div class="kv"><span class="l">Gateway</span><span class="r">{wan?.gateway ?? '—'}</span></div>
          <div class="kv"><span class="l">Uptime</span><span class="r">{formatUptime(sys?.uptimeSec ?? 0)}</span></div>
          {#if sys?.storageTotalKb != null && sys?.storageFreeKb != null}
            <div class="kv"><span class="l">Storage (Flash)</span><span class="r">{formatBytes((sys.storageUsedKb ?? 0) * 1024)} / {formatBytes(sys.storageTotalKb * 1024)} ({formatBytes(sys.storageFreeKb * 1024)} free)</span></div>
          {/if}
          <div class="kv"><span class="l">Clients</span><span class="r">{clients.length} online</span></div>
          {#if diag && clients.length && clients.every((c) => c.band === '?')}
            <div class="hint" style="margin-top:8px">Wi-Fi status unavailable: {diag}</div>
          {/if}
        {:else if selected === 'internet'}
          <div class="big"><div class="devicon"><Icon name="d-cloud" size={24} /></div><div><b>WAN · {wan?.up ? 'Connected' : 'Offline'}</b><div class="m">{wan?.proto}</div></div></div>
          {#if isPrivateIp(wan?.ipv4)}
            <div class="kv"><span class="l">Public IP</span><span class="r">{publicIp ?? '—'}</span></div>
            <div class="kv"><span class="l">Router WAN IP</span><span class="r">{wan?.ipv4}</span></div>
            <div class="hint" style="margin:6px 0 10px">Your ISP puts this router behind carrier-grade NAT. Port forwarding and DMZ cannot be reached from outside; Tailscale or outbound WireGuard still work.</div>
          {:else}
            <div class="kv"><span class="l">Public IP</span><span class="r">{wan?.ipv4 ?? '—'}</span></div>
          {/if}
          <div class="kv"><span class="l">Gateway</span><span class="r">{wan?.gateway ?? '—'}</span></div>
          <div class="kv"><span class="l">DNS</span><span class="r">{wan?.dns?.join(' · ') || '—'}</span></div>
          <div class="kv"><span class="l">Uptime</span><span class="r">{formatUptime(wan?.uptimeSec ?? 0)}</span></div>
        {:else if selectedClient()}
          {@const c = selectedClient()}
          <div class="big"><div class="devicon"><Icon name={c!.kind} size={24} /></div><div><b>{c!.name}</b><div class="m mono">{c!.mac}</div></div></div>
          <div class="kv"><span class="l">Connection</span><span class="r"><span class="bandchip {bandClass[c!.band]}">{bandName[c!.band]}</span></span></div>
          <div class="kv"><span class="l">IP address</span><span class="r">{c!.ip}</span></div>
          <div class="kv"><span class="l">Signal</span><span class="r"><span class="sig">{#each bars(c!.signal) as on, bi}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}</span></span></div>
          <button class="btn primary" style="width:100%;justify-content:center;margin-top:12px" on:click={() => inspectedDeviceMac.set(c!.mac)}>Manage device</button>
        {:else}
          <p class="hint">Select a device on the map.</p>
        {/if}
      </div>
    </div>
  </div>

  <div class="panel" style="margin-top:18px">
    <div class="panel-h">
      <h2>Connected Clients</h2>
      <input class="tsearch" type="search" placeholder="Search name, IP, or MAC…" bind:value={query} aria-label="Search connected clients" />
      <span class="sub">{filtered.length} of {clients.length} devices</span>
    </div>
    <div style="overflow-x:auto">
      <table class="clients">
        <thead><tr><th>Device</th><th>IP Address</th><th>Connection</th><th>Signal</th></tr></thead>
        <tbody>
          {#each filtered as c}
            <tr class:sel={selected === c.id} on:click={() => { selected = c.id; inspectedDeviceMac.set(c.mac); }}>
              <td><div class="cname"><span class="mi"><Icon name={c.kind} size={17} /></span><span><b>{c.name}</b><small>{c.mac}</small></span></div></td>
              <td class="mono">{c.ip}</td>
              <td><span class="bandchip {bandClass[c.band]}">{bandName[c.band]}</span></td>
              <td><span class="sig">{#each bars(c.signal) as on, bi}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}</span></td>
            </tr>
          {/each}
          {#if !clients.length}
            <tr><td colspan="4" style="color:var(--muted);padding:22px">No clients seen yet.</td></tr>
          {:else if !filtered.length}
            <tr><td colspan="4" style="color:var(--muted);padding:22px">No devices match “{query}”.</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>

  <LuciMap maxWidth="none" rows={[
    { what: 'Router overview, hardware port status, WAN status, radios & active clients', luci: 'Status → Overview (edit via Network → Interfaces / Wireless / Switch)' }
  ]} />
{/if}

<style>
  .topo-refresh-ic { display: inline-flex; align-items: center; justify-content: center; }
  .topo-refresh-ic.spinning { animation: spin .7s linear infinite; }
  @media (prefers-reduced-motion: reduce) {
    .topo-refresh-ic.spinning { animation-duration: 1.5s; }
  }
</style>
