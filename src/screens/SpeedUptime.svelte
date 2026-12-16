<script lang="ts">
  import { tr } from '../lib/i18n';
  import { POLL_MS } from '../lib/defaults';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import SpeedSummaryCards from '../components/speed/SpeedSummaryCards.svelte';
  import SpeedEngineControls from '../components/speed/SpeedEngineControls.svelte';
  import SpeedChart from '../components/speed/SpeedChart.svelte';
  import SpeedResults from '../components/speed/SpeedResults.svelte';
  import DowntimeLog from '../components/speed/DowntimeLog.svelte';
  import MonitorSettings from '../components/speed/MonitorSettings.svelte';
  import {
    loadMonitorSnapshot,
    saveMonitorConfig,
    runConnectivityProbe,
    runSpeedTest,
    getSpeedJob,
    clearMonitorHistory,
    summarizeDowntime,
    downtimeCsv,
    speedHistoryCsv,
    DEFAULT_MONITOR_CONFIG,
    type MonitorSnapshot,
    type MonitorConfig,
    type SpeedBackend
  } from '../lib/monitor';
  import {
    dnsServerWarn,
    effectiveEngine,
    hasAnySpeedTool,
    probeMessage,
    speedPreflight,
    speedText,
    toolsLabel,
    type SpeedCronOn
  } from '../lib/speedUptimeView';
  import { go, session } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let snap = $state<MonitorSnapshot | null>(null);
  let cfg = $state<MonitorConfig>({ ...DEFAULT_MONITOR_CONFIG });
  let origCfg = $state('');
  let loading = $state(true);
  let error = $state('');
  let speedBusy = $state(false);
  let speedPhase = $state('');
  let speedError = $state('');
  let probeBusy = $state(false);
  let saveBusy = $state(false);
  let clearTarget = $state<'downtime' | 'speed' | null>(null);
  let clearBusy = $state(false);
  let lastProbeMsg = $state('');
  let lastSpeedCron = $state<SpeedCronOn>('daily');
  let destroyed = false;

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
            toast(speedText(job.result), 'success');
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
      error = tr('speedUptime.couldNotLoadInternetUptime', 'Could not load internet uptime and speed history.');
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    void load();
  });
  onDestroy(() => {
    destroyed = true;
  });

  const dirty = $derived(Boolean(snap?.available && origCfg && JSON.stringify(cfg) !== origCfg));
  const summary = $derived(summarizeDowntime(snap?.events ?? []));
  const hasTool = $derived(hasAnySpeedTool(snap));
  const engine = $derived(effectiveEngine(cfg.speedBackend, snap));
  const dnsWarn = $derived(dnsServerWarn(engine, cfg.iperfServer));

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
    const problem = speedPreflight(reqBackend, srv);
    if (problem) {
      speedError = problem;
      toast(speedError, 'error');
      return;
    }
    speedBusy = true;
    speedError = '';
    speedPhase = `Starting ${reqBackend === 'auto' ? engine : reqBackend} speed test…`;
    try {
      const res = await runSpeedTest(reqBackend, reqBackend === 'http' ? '' : srv, (phase) => {
        speedPhase = phase;
      });
      toast(speedText(res), 'success');
      await load(true);
    } catch (e) {
      speedError = (e instanceof Error && e.message) || 'Speed test failed.';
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
      lastProbeMsg = probeMessage(r);
      toast(
        r.reachable
          ? `Internet probe OK (${r.latencyMs?.toFixed(1) ?? '—'} ms)`
          : `Probe target ${r.target} is unreachable`,
        r.reachable ? 'success' : 'error'
      );
      await load(true);
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Could not run connectivity check.', 'error');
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
      toast(tr('speedUptime.monitoringSettingsSaved', 'Monitoring settings saved'));
      await load(false);
      return true;
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Could not save monitoring settings.', 'error');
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
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Could not clear history.', 'error');
    } finally {
      clearBusy = false;
    }
  }

  onDestroy(
    registerUnsavedGuard({
      label: 'Speed & Uptime settings',
      isDirty: () => !$session.readOnly && dirty,
      save: saveSettings,
      discard: () => {
        if (origCfg) cfg = JSON.parse(origCfg);
      }
    })
  );
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('speedUptime.logInternetConnectionDropsAnd', 'Log internet connection drops and measure ISP download, upload, and bufferbloat latency.')}</p>
  </div>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
    {#if snap?.available && !$session.readOnly}
      <button class="btn" type="button" onclick={triggerProbe} disabled={probeBusy}>
        {probeBusy ? tr('common.checking', 'Checking…') : tr('speedUptime.checkConnectivity', 'Check connectivity')}
      </button>
      <button class="btn primary" type="button" onclick={() => triggerSpeedTest()} disabled={speedBusy || !hasTool}>
        {speedBusy ? tr('speedUptime.testingSpeed', 'Testing speed…') : tr('speedUptime.runSpeedTest', 'Run speed test')}
      </button>
    {/if}
  </div>
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:12px">
      <div class="skel" style="height:110px"></div>
      <div class="skel" style="height:160px"></div>
    </div>
  </div>
{:else if error || !snap}
  <div class="panel">
    <div class="panel-b" style="text-align:center;padding:40px">
      <p style="color:var(--crit-text);margin:0 0 14px">{error}</p>
      <button class="btn primary" onclick={() => load()}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else if !snap.available}
  <div class="panel" style="max-width:740px">
    <div class="panel-h">
      <h2>{tr('speedUptime.monitorHelperUnavailable', 'Monitor helper unavailable')}</h2>
      <span class="statechip st-sched">{tr('common.notInstalled', 'Not installed')}</span>
    </div>
    <div class="panel-b">
      <p style="margin:0 0 8px">
        {tr('speedUptime.the', 'The')} <span class="mono">flux.monitor</span> {tr('speedUptime.rpcdServiceWasNotDetected', 'rpcd service was not detected on this router.')}
      </p>
      <p class="hint" style="margin:0">
        {tr('speedUptime.upgradeThe', 'Upgrade the')} <span class="mono">{tr('speedUptime.flux', 'flux')}</span> {tr('speedUptime.packageToIncludeTheOpenwrt', 'package to include the OpenWrt')} <span class="mono">{tr('speedUptime.99FluxWan', '99-flux-wan')}</span> {tr('speedUptime.hotplugLoggerAndSpeedTest', 'hotplug logger and speed-test helper.')}
      </p>
    </div>
  </div>
{:else}
  <SpeedSummaryCards {snap} {summary} {lastProbeMsg} />

  <!-- Speed Test & Trend Panel -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h">
      <h2>
        {tr('speedUptime.speedTestHistory', 'Speed Test & History')} <Help
          text={tr('speedUptime.supportsBuiltInHttpsSpeed', 'Supports built-in HTTPS (speed.cloudflare.com via uclient-fetch/curl), speedtest-netperf (bufferbloat latency), or iperf3. Note: low-power router CPUs may cap below full gigabit ISP speeds.')}
        />
      </h2>
      <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
        <span class="statechip {hasTool ? 'st-ok' : 'st-sched'}">
          {toolsLabel(snap.tools)}
        </span>
        {#if snap.results.length}
          <button
            class="btn sm"
            type="button"
            onclick={() => downloadCsv('flux-speed-history.csv', speedHistoryCsv(snap?.results ?? []))}
          >
            {tr('common.exportCsv', 'Export CSV')}
          </button>
          {#if !$session.readOnly}
            <button class="btn sm ghost" type="button" onclick={() => (clearTarget = 'speed')}>{tr('common.clear', 'Clear')}</button>
          {/if}
        {/if}
      </div>
    </div>
    <div class="panel-b">
      {#if !$session.readOnly && hasTool}
        <SpeedEngineControls bind:cfg {snap} {engine} busy={speedBusy} {dnsWarn} />
      {/if}

      {#if !hasTool}
        <div class="caution" style="margin-bottom:14px;justify-content:space-between;flex-wrap:wrap;gap:12px">
          <span>
            <b>{tr('speedUptime.noSpeedTestToolFound', 'No speed test tool found.')}</b> {tr('common.install', 'Install')} <span class="mono">{tr('speedUptime.curl', 'curl')}</span> {tr('speedUptime.recommendedForCloudflareHttpsTests', '(recommended for Cloudflare HTTPS tests),')}
            <span class="mono">{tr('speedUptime.speedtestNetperf', 'speedtest-netperf')}</span>{tr('speedUptime.or', ', or')} <span class="mono">{tr('speedUptime.iperf3', 'iperf3')}</span> {tr('speedUptime.fromSoftware', 'from Software.')}
          </span>
          <button class="btn sm primary" type="button" onclick={() => go('software')}>{tr('common.openSoftware', 'Open Software ›')}</button>
        </div>
      {:else if speedBusy}
        <div class="ro-box" style="margin-bottom:14px">
          <div class="ro-row">
            <span class="ro-tag">{tr('speedUptime.running', 'Running')}</span><span class="ro-val">
              {speedPhase || tr('speedUptime.measuringDownloadUploadLatency', 'Measuring download, upload & latency…')}
            </span>
          </div>
        </div>
      {:else if speedError}
        <div class="caution" style="margin-bottom:14px;justify-content:space-between;flex-wrap:wrap;gap:12px">
          <span><b>{tr('speedUptime.speedTestFailed', 'Speed test failed:')}</b> {speedError}</span>
          {#if snap.tools.http}
            <button class="btn sm primary" type="button" onclick={() => triggerSpeedTest('http', '')}>
              {tr('speedUptime.runBuiltInHttpsTest', 'Run Built-in HTTPS Test')}
            </button>
          {/if}
        </div>
      {/if}

      <SpeedChart results={snap.results} />
    </div>

    <SpeedResults results={snap.results} {hasTool} />
  </div>

  <DowntimeLog
    events={snap.events}
    outageCount={summary.outageCount}
    onExport={() => downloadCsv('flux-downtime-log.csv', downtimeCsv(snap?.events ?? []))}
    onClear={() => (clearTarget = 'downtime')}
  />

  <MonitorSettings bind:cfg bind:lastSpeedCron {dirty} busy={saveBusy} onSave={saveSettings} />

  <LuciMap
    maxWidth="780px"
    rows={[
      {
        what: 'WAN ifup / ifdown downtime events',
        luci: 'Status → System Log (netifd hotplug)',
        config: '/etc/hotplug.d/iface/99-flux-wan'
      },
      {
        what: 'Probe & speed-test preferences',
        luci: 'System → Startup / Scheduled Tasks',
        config: '/etc/config/flux · /etc/crontabs/root'
      }
    ]}
  />
{/if}

<Modal
  open={clearTarget !== null}
  title={clearTarget === 'speed' ? tr('speedUptime.clearSpeedTestHistory', 'Clear speed test history?') : tr('speedUptime.clearDowntimeLog', 'Clear downtime log?')}
  message={tr('speedUptime.thisPermanentlyRemovesRecordedEntries', 'This permanently removes recorded entries from memory and persistent storage if enabled.')}
  confirmLabel={tr('speedUptime.clearHistory', 'Clear history')}
  danger={true}
  busy={clearBusy}
  onCancel={() => {
    clearTarget = null;
  }}
  onConfirm={confirmClear}
/>
