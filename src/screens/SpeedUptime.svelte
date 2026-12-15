<script lang="ts">
  import { POLL_MS, PROBE_HOST } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import BarTip from '../components/BarTip.svelte';
  import { tipAlign } from '../lib/chartTip';
  import { t } from '../lib/i18n';
  import {
    loadMonitorSnapshot,
    saveMonitorConfig,
    runConnectivityProbe,
    runSpeedTest,
    getSpeedJob,
    clearMonitorHistory,
    summarizeDowntime,
    formatDuration,
    downtimeCsv,
    speedHistoryCsv,
    DEFAULT_MONITOR_CONFIG,
    DNS_ONLY_IPS,
    type MonitorSnapshot,
    type MonitorConfig,
    type SpeedBackend
  } from '../lib/monitor';
  import { go, session } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let snap: MonitorSnapshot | null = null;
  let cfg: MonitorConfig = { ...DEFAULT_MONITOR_CONFIG };
  let origCfg = '';
  let loading = true;
  let error = '';
  let speedBusy = false;
  let speedPhase = '';
  let speedError = '';
  let probeBusy = false;
  let saveBusy = false;
  let clearTarget: 'downtime' | 'speed' | null = null;
  let clearBusy = false;
  let lastProbeMsg = '';
  let lastSpeedCron: Exclude<MonitorConfig['speedCron'], 'off'> = 'daily';
  let destroyed = false;

  function toggleSpeedCron(enabled: boolean) {
    if (enabled) {
      cfg.speedCron = lastSpeedCron || 'daily';
    } else {
      if (cfg.speedCron !== 'off') lastSpeedCron = cfg.speedCron;
      cfg.speedCron = 'off';
    }
  }

  async function resumePendingJob() {
    if (!snap?.job?.running || speedBusy) return;
    speedBusy = true;
    speedPhase = snap.job.phase || 'Speed test in progress…';
    try {
      const deadline = Date.now() + 65_000;
      while (!destroyed && Date.now() < deadline) {
        await new Promise((res) => setTimeout(res, POLL_MS.speedJob));
        const job = await getSpeedJob();
        if (job.phase) speedPhase = job.phase;
        if (!job.running) {
          if (job.ok && job.result) {
            toast(`Speed test: ↓ ${job.result.downMbps.toFixed(1)} Mbps · ↑ ${job.result.upMbps.toFixed(1)} Mbps`, 'success');
          } else if (job.error) {
            speedError = job.error;
            toast(job.error, 'error');
          }
          await load(true);
          break;
        }
      }
    } catch {
      speedError = 'Lost contact with the router while the speed test was running. Reload to see the result.';
    } finally {
      speedBusy = false;
      speedPhase = '';
    }
  }

  async function load(keepForm = false) {
    loading = !snap;
    try {
      snap = await loadMonitorSnapshot();
      if (!keepForm || !origCfg) {
        cfg = { ...snap.config };
        if (cfg.speedCron !== 'off') lastSpeedCron = cfg.speedCron;
        origCfg = JSON.stringify(cfg);
      }
      error = '';
      if (snap.job?.running && !speedBusy) {
        void resumePendingJob();
      }
    } catch {
      error = 'Could not load internet uptime and speed history.';
    } finally {
      loading = false;
    }
  }
  onMount(() => { void load(); });
  onDestroy(() => { destroyed = true; });

  $: dirty = Boolean(snap?.available && origCfg && JSON.stringify(cfg) !== origCfg);
  $: summary = summarizeDowntime(snap?.events ?? []);
  $: latestSpeed = snap?.results?.[0] ?? null;
  $: chartRuns = [...(snap?.results ?? [])].slice(0, 14).reverse();
  $: chartPeak = Math.max(20, ...chartRuns.map((r) => Math.max(r.downMbps, r.upMbps)));
  $: hasAnySpeedTool = Boolean(snap && (snap.tools.netperf || snap.tools.http || snap.tools.iperf3 || snap.tools.cli));
  $: effectiveEngine = cfg.speedBackend === 'auto'
    ? (snap?.tools.http ? 'http' : (snap?.tools.netperf ? 'netperf' : (snap?.tools.iperf3 ? 'iperf3' : (snap?.preferredBackend ?? 'http'))))
    : cfg.speedBackend;
  $: dnsServerWarn = Boolean((effectiveEngine === 'netperf' || effectiveEngine === 'iperf3') && cfg.iperfServer.trim() && DNS_ONLY_IPS.has(cfg.iperfServer.trim()));

  function fmtTs(sec: number): string {
    if (!sec) return '—';
    return new Date(sec * 1000).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function downloadCsv(filename: string, content: string) {
    const blob = new Blob([content], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function triggerSpeedTest(overrideBackend?: SpeedBackend, overrideServer?: string) {
    if (!snap || speedBusy) return;
    const reqBackend: SpeedBackend = overrideBackend ?? cfg.speedBackend;
    const srv = (overrideServer ?? cfg.iperfServer).trim();
    if (reqBackend === 'iperf3' && !srv) {
      speedError = 'Enter an iperf3 server address below (for example ping.online.net:5201 or a local iperf3 host).';
      toast(speedError, 'error');
      return;
    }
    if ((reqBackend === 'iperf3' || reqBackend === 'netperf') && DNS_ONLY_IPS.has(srv)) {
      speedError = `${srv} is a DNS/ping IP and does not run ${reqBackend}. Clear Custom test server to use default servers or switch to Built-in HTTPS.`;
      toast(speedError, 'error');
      return;
    }
    speedBusy = true;
    speedError = '';
    speedPhase = `Starting ${reqBackend === 'auto' ? effectiveEngine : reqBackend} speed test…`;
    try {
      const res = await runSpeedTest(reqBackend, reqBackend === 'http' ? '' : srv, (phase) => {
        speedPhase = phase;
      });
      toast(`Speed test: ↓ ${res.downMbps.toFixed(1)} Mbps · ↑ ${res.upMbps.toFixed(1)} Mbps`, 'success');
      await load(true);
    } catch (e: any) {
      speedError = e?.message || 'Speed test failed.';
      toast(speedError, 'error');
    } finally {
      speedBusy = false;
      speedPhase = '';
    }
  }

  async function triggerProbe() {
    if (!snap || probeBusy) return;
    probeBusy = true;
    try {
      const r = await runConnectivityProbe();
      lastProbeMsg = r.reachable
        ? `Reachable (${r.target}${r.latencyMs != null ? ` · ${r.latencyMs.toFixed(1)} ms` : ''})`
        : `Unreachable (${r.target})`;
      toast(r.reachable ? `Internet probe OK (${r.latencyMs?.toFixed(1) ?? '—'} ms)` : `Probe target ${r.target} is unreachable`, r.reachable ? 'success' : 'error');
      await load(true);
    } catch (e: any) {
      toast(e?.message || 'Could not run connectivity check.', 'error');
    } finally {
      probeBusy = false;
    }
  }

  async function saveSettings(): Promise<boolean> {
    if (!snap) return false;
    saveBusy = true;
    try {
      await saveMonitorConfig(cfg);
      origCfg = JSON.stringify(cfg);
      toast('Monitoring settings saved');
      await load(false);
      return true;
    } catch (e: any) {
      toast(e?.message || 'Could not save monitoring settings.', 'error');
      return false;
    } finally {
      saveBusy = false;
    }
  }

  async function confirmClear() {
    if (!clearTarget) return;
    clearBusy = true;
    try {
      await clearMonitorHistory(clearTarget);
      toast(clearTarget === 'speed' ? 'Speed test history cleared' : 'Downtime log cleared', 'info');
      clearTarget = null;
      await load(true);
    } catch (e: any) {
      toast(e?.message || 'Could not clear history.', 'error');
    } finally {
      clearBusy = false;
    }
  }

  onDestroy(registerUnsavedGuard({
    label: 'Speed & Uptime settings',
    isDirty: () => !$session.readOnly && dirty,
    save: saveSettings,
    discard: () => { if (origCfg) cfg = JSON.parse(origCfg); }
  }));
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Log internet connection drops and measure ISP download, upload, and bufferbloat latency.</p>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    {#if snap?.available && !$session.readOnly}
      <button class="btn" type="button" on:click={triggerProbe} disabled={probeBusy}>
        {probeBusy ? 'Checking…' : 'Check connectivity'}
      </button>
      <button class="btn primary" type="button" on:click={() => triggerSpeedTest()} disabled={speedBusy || !hasAnySpeedTool}>
        {speedBusy ? 'Testing speed…' : 'Run speed test'}
      </button>
    {/if}
  </div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:110px"></div><div class="skel" style="height:160px"></div></div></div>
{:else if error || !snap}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={() => load()}>Retry</button></div></div>
{:else if !snap.available}
  <div class="panel" style="max-width:740px">
    <div class="panel-h"><h2>Monitor helper unavailable</h2><span class="statechip st-sched">Not installed</span></div>
    <div class="panel-b">
      <p style="margin:0 0 8px">The <span class="mono">flux.monitor</span> rpcd service was not detected on this router.</p>
      <p class="hint" style="margin:0">Upgrade the <span class="mono">flux</span> package to include the OpenWrt <span class="mono">99-flux-wan</span> hotplug logger and speed-test helper.</p>
    </div>
  </div>
{:else}
  <!-- Summary Cards -->
  <div class="home-cards" style="grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));margin-bottom:18px">
    <div class="hcard" style="cursor:default">
      <div class="hcard-top">
        <div class="hcard-id">
          <span class="hcard-ic {snap.wanUp && !summary.currentlyDown ? 'tone-good' : 'tone-crit'}"><Icon name="i-wan" size={18} /></span>
          <span class="hcard-title">Internet Availability</span>
        </div>
        <span class="statechip {snap.wanUp && !summary.currentlyDown ? 'st-ok' : 'st-paused'}">
          {snap.wanUp && !summary.currentlyDown ? 'Online' : 'Offline'}
        </span>
      </div>
      <div>
        <div class="hcard-hero">
          <span class="hero-main mono">{summary.availabilityPct != null ? `${summary.availabilityPct.toFixed(2)}%` : '100%'}</span>
        </div>
        <div class="hcard-sub" style="margin-top:4px">{summary.outageCount} outage{summary.outageCount === 1 ? '' : 's'} logged</div>
      </div>
      <div class="hcard-foot">
        <span class="hcard-sub mono">
          {summary.totalDowntimeSec > 0
            ? `Total downtime ${formatDuration(summary.totalDowntimeSec)}`
            : (lastProbeMsg || `Up ${formatDuration(snap.wanUptimeSec)}`)}
        </span>
      </div>
    </div>

    <div class="hcard" style="cursor:default">
      <div class="hcard-top">
        <div class="hcard-id">
          <span class="hcard-ic tone-violet"><Icon name="i-qos" size={18} /></span>
          <span class="hcard-title">Latest Speed Test</span>
        </div>
        <span class="chip mono" style="margin:0">{latestSpeed ? latestSpeed.backend : (snap.preferredBackend ?? 'no tool')}</span>
      </div>
      <div class="hcard-split">
        <div class="hcard-stat down">
          <div class="sk">Download</div>
          <div class="sv mono">{latestSpeed ? latestSpeed.downMbps.toFixed(1) : '—'}<small>Mbps</small></div>
        </div>
        <div class="hcard-stat up">
          <div class="sk">Upload</div>
          <div class="sv mono">{latestSpeed ? latestSpeed.upMbps.toFixed(1) : '—'}<small>Mbps</small></div>
        </div>
      </div>
      <div class="hcard-foot">
        <span class="hcard-sub mono">
          {#if latestSpeed}
            {latestSpeed.loadedPingMs > 0
              ? `Loaded latency ${latestSpeed.loadedPingMs.toFixed(1)} ms`
              : `Ping ${latestSpeed.pingMs.toFixed(1)} ms`} · {fmtTs(latestSpeed.ts)}
          {:else}
            Run a speed test to establish a baseline
          {/if}
        </span>
      </div>
    </div>
  </div>

  <!-- Speed Test & Trend Panel -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h">
      <h2>Speed Test &amp; History <Help text="Supports built-in HTTPS (speed.cloudflare.com via uclient-fetch/curl), speedtest-netperf (bufferbloat latency), or iperf3. Note: low-power router CPUs may cap below full gigabit ISP speeds." /></h2>
      <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
        <span class="statechip {hasAnySpeedTool ? 'st-ok' : 'st-sched'}">
          {snap.tools.http ? (snap.tools.netperf ? 'Cloudflare HTTPS + netperf' : snap.tools.iperf3 ? 'Cloudflare HTTPS + iperf3' : 'Cloudflare HTTPS ready') : snap.tools.netperf ? 'netperf ready' : snap.tools.iperf3 ? 'iperf3 ready' : 'Tool needed'}
        </span>
        {#if snap.results.length}
          <button class="btn sm" type="button" on:click={() => downloadCsv('flux-speed-history.csv', speedHistoryCsv(snap?.results ?? []))}>Export CSV</button>
          {#if !$session.readOnly}
            <button class="btn sm ghost" type="button" on:click={() => (clearTarget = 'speed')}>Clear</button>
          {/if}
        {/if}
      </div>
    </div>
    <div class="panel-b">
      {#if !$session.readOnly && hasAnySpeedTool}
        <div class="sp-controls">
          <label class="sp-ctl">
            <span class="hint">Engine</span>
            <select bind:value={cfg.speedBackend} disabled={speedBusy}>
              <option value="auto">Auto ({snap.tools.http ? 'Cloudflare HTTPS · Recommended' : snap.tools.netperf ? 'speedtest-netperf' : 'iperf3'})</option>
              {#if snap.tools.http}<option value="http">Built-in HTTPS (Cloudflare)</option>{/if}
              {#if snap.tools.netperf}<option value="netperf">speedtest-netperf</option>{/if}
              {#if snap.tools.iperf3}<option value="iperf3">iperf3</option>{/if}
              {#if snap.tools.cli}<option value="cli">speedtest CLI</option>{/if}
            </select>
          </label>
          {#if effectiveEngine === 'netperf' || effectiveEngine === 'iperf3'}
            <label class="sp-ctl" style="flex:1 1 240px">
              <span class="hint">Test server ({effectiveEngine === 'netperf' ? 'blank = auto bufferbloat.net mirrors' : 'iperf3 host'})</span>
              <input
                type="text"
                class="mono"
                class:field-err={dnsServerWarn}
                bind:value={cfg.iperfServer}
                placeholder={effectiveEngine === 'netperf' ? 'netperf.bufferbloat.net (auto)' : 'e.g. 192.168.1.10 or ping.online.net:5201'}
                disabled={speedBusy}
              />
            </label>
          {:else}
            <div class="sp-ctl" style="flex:1 1 240px">
              <span class="hint">Test server</span>
              <div class="mono" style="padding:9px 12px;border:1px solid var(--line-soft);border-radius:10px;background:var(--panel-2);font-size:13.5px;color:var(--ink-dim)">
                speed.cloudflare.com (built-in HTTPS)
              </div>
            </div>
          {/if}
        </div>
        {#if effectiveEngine === 'netperf' || effectiveEngine === 'iperf3'}
          <div class="sp-presets">
            <span class="hint">Quick servers:</span>
            {#if effectiveEngine === 'netperf'}
              {#each ['netperf.bufferbloat.net', 'netperf-east.bufferbloat.net', 'netperf-west.bufferbloat.net', 'netperf-eu.bufferbloat.net'] as host}
                <button type="button" class="btn sm ghost" style="min-width:auto;height:28px;padding:0 10px;font-size:12px" on:click={() => { cfg.iperfServer = host; }}>{host}</button>
              {/each}
            {:else}
              {#each ['ping.online.net:5201', 'ping.online.net:5205', 'speedtest.uztelecom.uz:5202'] as host}
                <button type="button" class="btn sm ghost" style="min-width:auto;height:28px;padding:0 10px;font-size:12px" on:click={() => { cfg.iperfServer = host; }}>{host}</button>
              {/each}
            {/if}
            {#if cfg.iperfServer}
              <button type="button" class="btn sm ghost" style="min-width:auto;height:28px;padding:0 10px;font-size:12px" on:click={() => { cfg.iperfServer = ''; }}>Clear</button>
            {/if}
          </div>
        {/if}
        {#if dnsServerWarn}
          <p class="hint" style="color:var(--crit);margin:6px 0 12px">
            <b>{cfg.iperfServer.trim()}</b> is a DNS/ping IP and does not run an iperf3/netperf speed server. Clear it or switch Engine to <b>Built-in HTTPS (Cloudflare)</b>.
          </p>
        {/if}
        {#if effectiveEngine === 'http' && snap.tools.http && snap.tools.curl === false}
          <div class="caution" style="margin:6px 0 12px;justify-content:space-between;flex-wrap:wrap;gap:10px">
            <span><b>Download-only mode:</b> Built-in <span class="mono">uclient-fetch</span> cannot upload binary payloads to Cloudflare. Install <span class="mono">curl</span> for upload speed tests.</span>
            {#if !$session.readOnly}<button class="btn sm primary" type="button" on:click={() => go('software')}>Install curl ›</button>{/if}
          </div>
        {/if}
      {/if}

      {#if !hasAnySpeedTool}
        <div class="caution" style="margin-bottom:14px;justify-content:space-between;flex-wrap:wrap;gap:12px">
          <span><b>No speed test tool found.</b> Install <span class="mono">curl</span> (recommended for Cloudflare HTTPS tests), <span class="mono">speedtest-netperf</span>, or <span class="mono">iperf3</span> from Software.</span>
          <button class="btn sm primary" type="button" on:click={() => go('software')}>Open Software ›</button>
        </div>
      {:else if speedBusy}
        <div class="ro-box" style="margin-bottom:14px">
          <div class="ro-row"><span class="ro-tag">Running</span><span class="ro-val">{speedPhase || 'Measuring download, upload & latency…'}</span></div>
        </div>
      {:else if speedError}
        <div class="caution" style="margin-bottom:14px;justify-content:space-between;flex-wrap:wrap;gap:12px">
          <span><b>Speed test failed:</b> {speedError}</span>
          {#if snap.tools.http}
            <button class="btn sm primary" type="button" on:click={() => triggerSpeedTest('http', '')}>Run Built-in HTTPS Test</button>
          {/if}
        </div>
      {/if}

      {#if chartRuns.length}
        <div class="sp-legend hint">
          <span><i class="lg" style="background:var(--rate-down)"></i> Download (Mbps)</span>
          <span><i class="lg" style="background:var(--rate-up)"></i> Upload (Mbps)</span>
        </div>
        <div class="sp-chart" role="group" aria-label="Speed test history">
          {#each chartRuns as r, idx}
            <button type="button" class="sp-col has-tip" aria-label={`${fmtTs(r.ts)}: download ${r.downMbps.toFixed(1)} Mbps, upload ${r.upMbps.toFixed(1)} Mbps`}>
              <BarTip label={fmtTs(r.ts)} down={`${r.downMbps.toFixed(1)} Mbps`} up={`${r.upMbps.toFixed(1)} Mbps`} align={tipAlign(idx, chartRuns.length)} />
              <div class="sp-bars">
                <i class="dn" style="height:{Math.max(6, Math.round((r.downMbps / chartPeak) * 100))}%"></i>
                <i class="up" style="height:{Math.max(6, Math.round((r.upMbps / chartPeak) * 100))}%"></i>
              </div>
              <b>{Math.round(r.downMbps)}</b>
              <span class="hint">{new Date(r.ts * 1000).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' })}</span>
            </button>
          {/each}
        </div>
      {/if}
    </div>

    {#if snap.results.length}
      <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
        <thead><tr><th>Date</th><th>Download</th><th>Upload</th><th>Latency</th><th>Tool / Server</th></tr></thead>
        <tbody>
          {#each snap.results as r}
            <tr style="cursor:default">
              <td class="mono">{fmtTs(r.ts)}</td>
              <td class="mono"><b>↓ {r.downMbps.toFixed(1)} Mbps</b></td>
              <td class="mono">↑ {r.upMbps.toFixed(1)} Mbps</td>
              <td class="mono hint">{r.loadedPingMs > 0 ? `${r.loadedPingMs.toFixed(1)} ms loaded` : `${r.pingMs.toFixed(1)} ms`}</td>
              <td class="mono hint">{r.backend} · {r.server}</td>
            </tr>
          {/each}
        </tbody>
      </table></div>
      <div class="mcard-list">
        {#each snap.results as r}
          <div class="mcard">
            <div class="mcard-h">
              <b class="mono">↓ {r.downMbps.toFixed(1)} / ↑ {r.upMbps.toFixed(1)} Mbps</b>
              <span class="chip mono">{r.backend}</span>
            </div>
            <div class="mcard-meta mono">
              <span>{fmtTs(r.ts)}</span>
              <span>{r.loadedPingMs > 0 ? `${r.loadedPingMs.toFixed(1)} ms loaded` : `${r.pingMs.toFixed(1)} ms ping`}</span>
              <span>{r.server}</span>
            </div>
          </div>
        {/each}
      </div>
    {:else if hasAnySpeedTool}
      <div class="panel-b" style="padding-top:0"><p class="hint" style="margin:0">No speed test runs recorded yet. Click <b>Run speed test</b> above.</p></div>
    {/if}
  </div>

  <!-- Downtime Timeline Panel -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h">
      <h2>Internet Downtime Log <Help text="Records netifd WAN interface drops/recoveries automatically plus upstream outages if Active Connectivity Probe is enabled below." /></h2>
      <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
        <span class="statechip {summary.outageCount > 0 ? 'st-paused' : 'st-ok'}">{snap.events.length} {snap.events.length === 1 ? 'event' : 'events'}</span>
        {#if snap.events.length}
          <button class="btn sm" type="button" on:click={() => downloadCsv('flux-downtime-log.csv', downtimeCsv(snap?.events ?? []))}>Export CSV</button>
          {#if !$session.readOnly}
            <button class="btn sm ghost" type="button" on:click={() => (clearTarget = 'downtime')}>Clear</button>
          {/if}
        {/if}
      </div>
    </div>

    {#if snap.events.length}
      <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
        <thead><tr><th>Time</th><th>Event</th><th>Interface</th><th>Outage Duration</th><th>Details</th></tr></thead>
        <tbody>
          {#each snap.events as ev}
            <tr style="cursor:default">
              <td class="mono">{fmtTs(ev.ts)}</td>
              <td><span class="statechip {ev.action === 'down' ? 'st-paused' : 'st-ok'}">{ev.action === 'down' ? 'Disconnected' : 'Connected'}</span></td>
              <td class="mono">{ev.iface} <span class="hint">({ev.source || 'hotplug'})</span></td>
              <td class="mono">{ev.action === 'up' && ev.durationSec > 0 ? formatDuration(ev.durationSec) : '—'}</td>
              <td class="mono hint">{ev.ip || '—'}{ev.latencyMs != null && ev.latencyMs > 0 ? ` · ${ev.latencyMs.toFixed(1)} ms` : ''}</td>
            </tr>
          {/each}
        </tbody>
      </table></div>
      <div class="mcard-list">
        {#each snap.events as ev}
          <div class="mcard">
            <div class="mcard-h">
              <div>
                <b class="mono">{ev.iface}</b>
                <div class="hint mono">{fmtTs(ev.ts)}</div>
              </div>
              <span class="statechip {ev.action === 'down' ? 'st-paused' : 'st-ok'}">{ev.action === 'down' ? 'Disconnected' : 'Connected'}</span>
            </div>
            <div class="mcard-meta mono">
              <span>Source: {ev.source || 'hotplug'}</span>
              {#if ev.action === 'up' && ev.durationSec > 0}<span>Outage: {formatDuration(ev.durationSec)}</span>{/if}
              {#if ev.ip}<span>{ev.ip}</span>{/if}
            </div>
          </div>
        {/each}
      </div>
    {:else}
      <div class="panel-b"><p class="hint" style="margin:0">No WAN drops or probe outages recorded since boot.</p></div>
    {/if}
  </div>

  <!-- Monitoring & Storage Settings -->
  <div class="panel" style="max-width:780px">
    <div class="panel-h">
      <h2>Monitoring &amp; Storage Options</h2>
      <div style="display:flex;align-items:center;gap:10px;margin-left:auto;flex-wrap:wrap">
        <span class="hint" style="font-size:12.5px">Save across reboots <Help text="Off (default): logs stay in RAM (/tmp) with zero storage wear. On: mirrors the latest 50 downtime &amp; speed entries to /etc/flux/ when states change." /></span>
        <span class="statechip {cfg.persistFlash ? 'st-sched' : 'st-ok'}">{cfg.persistFlash ? 'Saved to storage' : 'RAM-only'}</span>
        <label class="toggle" aria-label="Save logs across reboots"><input type="checkbox" bind:checked={cfg.persistFlash} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label>
      </div>
    </div>
    <div class="panel-b">
      <div class="form-row">
        <div class="lbl">Active connectivity probe<Help text="Pings an upstream target on a cron schedule to detect ISP outages even when your Ethernet/fiber link stays physically up. Logs state changes only." /></div>
        <div class="ctl">
          <label class="toggle"><input type="checkbox" bind:checked={cfg.probeEnabled} disabled={$session.readOnly} aria-describedby="probe-optin" /><span class="track"></span><span class="knob"></span></label>
          <div class="hint" id="probe-optin">{t('monitor.probeOptIn', { target: cfg.probeTarget, minutes: cfg.probeIntervalMin })}</div>
        </div>
      </div>

      {#if cfg.probeEnabled}
        <div class="form-row">
          <div class="lbl">Probe interval</div>
          <div class="ctl">
            <select bind:value={cfg.probeIntervalMin} disabled={$session.readOnly}>
              <option value={1}>Every 1 minute</option>
              <option value={5}>Every 5 minutes (recommended)</option>
              <option value={15}>Every 15 minutes</option>
              <option value={60}>Every hour</option>
            </select>
          </div>
        </div>
        <div class="form-row">
          <div class="lbl">Probe target<Help text="Public IP or hostname pinged by the router to verify internet reachability." /></div>
          <div class="ctl"><input type="text" class="mono" bind:value={cfg.probeTarget} placeholder={PROBE_HOST} disabled={$session.readOnly} /></div>
        </div>
      {/if}

      <div class="form-row" style={cfg.speedCron === 'off' ? 'border:0' : ''}>
        <div class="lbl">Automated speed test<Help text="Optionally run speed tests automatically on a cron schedule using your selected engine (consumes data and router CPU briefly)." /></div>
        <div class="ctl"><label class="toggle" aria-label="Enable automated speed test schedule"><input type="checkbox" checked={cfg.speedCron !== 'off'} disabled={$session.readOnly} on:change={(e) => toggleSpeedCron(e.currentTarget.checked)} /><span class="track"></span><span class="knob"></span></label></div>
      </div>

      {#if cfg.speedCron !== 'off'}
        <div class="form-row" style="border:0">
          <div class="lbl">Schedule</div>
          <div class="ctl" style="flex-wrap:wrap;gap:8px">
            <select bind:value={cfg.speedCron} on:change={() => { if (cfg.speedCron !== 'off') lastSpeedCron = cfg.speedCron; }} disabled={$session.readOnly}>
              <option value="hourly">Hourly</option>
              <option value="every6h">Every 6 hours</option>
              <option value="every12h">Every 12 hours</option>
              <option value="daily">Every 24 hours (daily)</option>
              <option value="weekly">Weekly (Sunday)</option>
            </select>
            {#if cfg.speedCron === 'daily' || cfg.speedCron === 'weekly'}
              <span class="hint">at</span>
              <input
                type="time"
                value={cfg.speedCronTime || '04:15'}
                on:change={(e) => { cfg.speedCronTime = e.currentTarget.value || '04:15'; }}
                disabled={$session.readOnly}
                aria-label="Scheduled speed test time"
              />
            {/if}
          </div>
        </div>
      {/if}

      {#if !$session.readOnly}
        <div class="form-actions">
          <button class="btn primary" type="button" on:click={saveSettings} disabled={!dirty || saveBusy}>
            {saveBusy ? 'Saving…' : 'Save settings'}
          </button>
        </div>
      {/if}
    </div>
  </div>

  <LuciMap maxWidth="780px" rows={[
    { what: 'WAN ifup / ifdown downtime events', luci: 'Status → System Log (netifd hotplug)', config: '/etc/hotplug.d/iface/99-flux-wan' },
    { what: 'Probe & speed-test preferences', luci: 'System → Startup / Scheduled Tasks', config: '/etc/config/flux · /etc/crontabs/root' }
  ]} />
{/if}

<Modal
  open={clearTarget !== null}
  title={clearTarget === 'speed' ? 'Clear speed test history?' : 'Clear downtime log?'}
  message="This permanently removes recorded entries from memory and persistent storage if enabled."
  confirmLabel="Clear history"
  danger={true}
  busy={clearBusy}
  onCancel={() => { clearTarget = null; }}
  onConfirm={confirmClear}
/>

<style>
  .sp-controls { display: flex; flex-wrap: wrap; gap: 10px 14px; margin-bottom: 10px; align-items: flex-end; }
  .sp-ctl { display: flex; flex-direction: column; gap: 4px; flex: 1 1 190px; min-width: min(190px, 100%); }
  .sp-ctl select, .sp-ctl input { width: 100%; }
  .sp-presets { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 14px; }
  .sp-legend { display: flex; justify-content: flex-end; gap: 14px; margin-bottom: 10px; font-size: 12px; }
  .sp-chart { display: flex; align-items: flex-end; gap: 10px; height: 150px; padding: 6px 2px 0; overflow-x: auto; }
  .sp-col { all: unset; position: relative; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 34px; flex: 1; font-size: 11.5px; }
  .sp-bars { width: 100%; max-width: 30px; height: 104px; display: flex; align-items: flex-end; gap: 3px; padding: 3px; border-radius: 8px; background: var(--panel-2); border: 1px solid var(--line-soft); }
  .sp-bars i { flex: 1; display: block; border-radius: 3px 3px 0 0; transition: height .3s; }
  .sp-bars i.dn { background: var(--rate-down); }
  .sp-bars i.up { background: var(--rate-up); }
</style>
