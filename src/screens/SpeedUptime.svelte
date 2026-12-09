<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    loadMonitorSnapshot,
    saveMonitorConfig,
    runConnectivityProbe,
    runSpeedTest,
    clearMonitorHistory,
    summarizeDowntime,
    formatDuration,
    downtimeCsv,
    speedHistoryCsv,
    DEFAULT_MONITOR_CONFIG,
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
  let probeBusy = false;
  let saveBusy = false;
  let clearTarget: 'downtime' | 'speed' | null = null;
  let clearBusy = false;
  let lastProbeMsg = '';

  async function load(keepForm = false) {
    loading = !snap;
    try {
      snap = await loadMonitorSnapshot();
      if (!keepForm || !origCfg) {
        cfg = { ...snap.config };
        origCfg = JSON.stringify(cfg);
      }
      error = '';
    } catch {
      error = 'Could not load internet uptime and speed history.';
    } finally {
      loading = false;
    }
  }
  onMount(() => { void load(); });

  $: dirty = Boolean(snap?.available && origCfg && JSON.stringify(cfg) !== origCfg);
  $: summary = summarizeDowntime(snap?.events ?? []);
  $: latestSpeed = snap?.results?.[0] ?? null;
  $: chartRuns = [...(snap?.results ?? [])].slice(0, 14).reverse();
  $: chartPeak = Math.max(20, ...chartRuns.map((r) => Math.max(r.downMbps, r.upMbps)));
  $: hasAnySpeedTool = Boolean(snap && (snap.tools.netperf || snap.tools.iperf3 || snap.tools.cli));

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

  async function triggerSpeedTest() {
    if (!snap || speedBusy) return;
    const reqBackend: SpeedBackend = cfg.speedBackend;
    if (reqBackend === 'iperf3' && !cfg.iperfServer.trim()) {
      toast('Enter an iperf3 server address under Advanced Speed Test options first.', 'error');
      return;
    }
    speedBusy = true;
    try {
      const res = await runSpeedTest(reqBackend, cfg.iperfServer.trim());
      toast(`Speed test: ↓ ${res.downMbps.toFixed(1)} Mbps · ↑ ${res.upMbps.toFixed(1)} Mbps`, 'success');
      await load(true);
    } catch (e: any) {
      toast(e?.message || 'Speed test failed.', 'error');
    } finally {
      speedBusy = false;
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
    <div class="breadcrumb">Traffic &amp; QoS</div>
    <h1>Speed &amp; Uptime</h1>
    <p>Log internet connection drops and measure ISP download, upload, and bufferbloat latency.</p>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    {#if snap?.available && !$session.readOnly}
      <button class="btn" type="button" on:click={triggerProbe} disabled={probeBusy}>
        {probeBusy ? 'Checking…' : 'Check connectivity'}
      </button>
      <button class="btn primary" type="button" on:click={triggerSpeedTest} disabled={speedBusy || !hasAnySpeedTool}>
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
      <div class="hcard-hero">
        <span class="hero-main mono">{summary.availabilityPct != null ? `${summary.availabilityPct.toFixed(2)}%` : '100%'}</span>
        <small>{summary.outageCount} outage{summary.outageCount === 1 ? '' : 's'} logged</small>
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
      <h2>Speed Test &amp; History <Help text="Runs directly from the router via speedtest-netperf (recommended for bufferbloat), iperf3, or speedtest-cli. Note: low-power router CPUs may cap below full gigabit ISP speeds." /></h2>
      <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
        <span class="statechip {hasAnySpeedTool ? 'st-ok' : 'st-sched'}">
          {snap.tools.netperf ? 'netperf ready' : snap.tools.iperf3 ? 'iperf3 ready' : snap.tools.cli ? 'cli ready' : 'Tool needed'}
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
      {#if !hasAnySpeedTool}
        <div class="caution" style="margin-bottom:14px;justify-content:space-between;flex-wrap:wrap;gap:12px">
          <span><b>No speed test package installed.</b> Install <span class="mono">speedtest-netperf</span> (recommended) or <span class="mono">iperf3</span> from Software.</span>
          <button class="btn sm primary" type="button" on:click={() => go('software')}>Open Software ›</button>
        </div>
      {:else if speedBusy}
        <div class="ro-box" style="margin-bottom:14px">
          <div class="ro-row"><span class="ro-tag">Running</span><span class="ro-val">Measuring download, upload &amp; latency under load (up to 45s)…</span></div>
        </div>
      {/if}

      {#if chartRuns.length}
        <div class="sp-legend hint">
          <span><i class="lg" style="background:var(--accent)"></i> Download (Mbps)</span>
          <span><i class="lg" style="background:var(--good)"></i> Upload (Mbps)</span>
        </div>
        <div class="sp-chart" role="img" aria-label="Speed test history bars">
          {#each chartRuns as r}
            <div class="sp-col" title={`${fmtTs(r.ts)}: ↓ ${r.downMbps.toFixed(1)} Mbps, ↑ ${r.upMbps.toFixed(1)} Mbps`}>
              <div class="sp-bars">
                <i class="dn" style="height:{Math.max(6, Math.round((r.downMbps / chartPeak) * 100))}%"></i>
                <i class="up" style="height:{Math.max(6, Math.round((r.upMbps / chartPeak) * 100))}%"></i>
              </div>
              <b>{Math.round(r.downMbps)}</b>
              <span class="hint">{new Date(r.ts * 1000).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' })}</span>
            </div>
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
        <span class="statechip {summary.outageCount > 0 ? 'st-paused' : 'st-ok'}">{snap.events.length} events</span>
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

  <!-- Monitoring & Flash Storage Settings -->
  <div class="panel" style="max-width:780px">
    <div class="panel-h">
      <h2>Monitoring &amp; Storage Options</h2>
      <span class="statechip {cfg.persistFlash ? 'st-sched' : 'st-ok'}">{cfg.persistFlash ? 'Flash summary on' : 'RAM-only (no flash wear)'}</span>
    </div>
    <div class="panel-b">
      <div class="form-row">
        <div class="lbl">Active connectivity probe<Help text="Pings an upstream target on a cron schedule to detect ISP outages even when your Ethernet/fiber link stays physically up. Logs state changes only." /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={cfg.probeEnabled} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div>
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
          <div class="ctl"><input type="text" class="mono" bind:value={cfg.probeTarget} placeholder="1.1.1.1" disabled={$session.readOnly} /></div>
        </div>
      {/if}

      <div class="form-row">
        <div class="lbl">Keep summary across reboots<Help text="Off (default): logs stay in RAM (/tmp) with zero router flash wear. On: mirrors the latest 50 transitions and speed runs to /etc/flux/ only when states change." /></div>
        <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={cfg.persistFlash} disabled={$session.readOnly} /><span class="track"></span><span class="knob"></span></label></div>
      </div>

      <details class="adv" style="margin-top:8px">
        <summary>Advanced speed test &amp; schedule options</summary>
        <div class="advb">
          <div class="form-row">
            <div class="lbl">Preferred test engine</div>
            <div class="ctl">
              <select bind:value={cfg.speedBackend} disabled={$session.readOnly}>
                <option value="auto">Auto-detect (netperf → iperf3 → cli)</option>
                <option value="netperf">speedtest-netperf</option>
                <option value="iperf3">iperf3</option>
                <option value="cli">speedtest-cli / Ookla CLI</option>
              </select>
            </div>
          </div>
          <div class="form-row">
            <div class="lbl">Custom test server<Help text="Optional hostname or IP (e.g. netperf-west.bufferbloat.net or iperf.he.net:5201). Required if using iperf3." /></div>
            <div class="ctl"><input type="text" class="mono" bind:value={cfg.iperfServer} placeholder="Optional host or host:port" disabled={$session.readOnly} /></div>
          </div>
          <div class="form-row" style="border:0">
            <div class="lbl">Automated speed test schedule<Help text="Optionally runs an off-peak test at 04:15 via cron (note: consumes data and router CPU briefly)." /></div>
            <div class="ctl">
              <select bind:value={cfg.speedCron} disabled={$session.readOnly}>
                <option value="off">Off (manual only)</option>
                <option value="daily">Daily at 04:15</option>
                <option value="weekly">Weekly (Sunday 04:15)</option>
              </select>
            </div>
          </div>
        </div>
      </details>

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
  .sp-legend { display: flex; justify-content: flex-end; gap: 14px; margin-bottom: 10px; font-size: 12px; }
  .sp-chart { display: flex; align-items: flex-end; gap: 10px; height: 150px; padding: 6px 2px 0; overflow-x: auto; }
  .sp-col { display: flex; flex-direction: column; align-items: center; gap: 4px; min-width: 34px; flex: 1; font-size: 11.5px; }
  .sp-bars { width: 100%; max-width: 30px; height: 104px; display: flex; align-items: flex-end; gap: 3px; padding: 3px; border-radius: 8px; background: var(--panel-2); border: 1px solid var(--line-soft); }
  .sp-bars i { flex: 1; display: block; border-radius: 3px 3px 0 0; transition: height .3s; }
  .sp-bars i.dn { background: var(--accent); }
  .sp-bars i.up { background: var(--good); }
</style>
