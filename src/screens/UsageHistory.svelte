<script lang="ts">
  import { tr } from '../lib/i18n';
  import { errorText } from '../lib/errors';
  import { pageMeta } from '../lib/stores';
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import BarTip from '../components/BarTip.svelte';
  import { tipAlign } from '../lib/chartTip';
  import { configureVnstatInterfaces, EMPTY_VNSTAT, loadVnstat, loadPerDevice, type VnstatData, type PerDeviceData, type UsagePoint } from '../lib/history';
  import { formatBytes } from '../lib/net';
  import { go, session } from '../lib/stores';
  import { toast } from '../lib/toast';

  let vnstat: VnstatData | null = null;
  let perdev: PerDeviceData | null = null;
  let loading = true;
  let error = '';
  /** Chart period; weeks are built from the daily totals, years come from vnstat (lib/history.ts). */
  const SPANS = [
    { id: 'days', label: 'Daily' },
    { id: 'weeks', label: 'Weekly' },
    { id: 'months', label: 'Monthly' },
    { id: 'years', label: 'Yearly' }
  ] as const;
  type Span = (typeof SPANS)[number]['id'];
  let span: Span = 'days';
  let editingIfaces = false;
  let pickedIfaces: string[] = [];
  let vnBusy = false;

  async function load() {
    loading = true;
    try {
      [vnstat, perdev] = await Promise.all([
        loadVnstat().catch(() => EMPTY_VNSTAT),
        loadPerDevice().catch(() => ({ installed: false, rows: [] } as PerDeviceData))
      ]);
      if (vnstat?.installed) {
        pickedIfaces = vnstat.trackedInterfaces.length
          ? [...vnstat.trackedInterfaces]
          : vnstat.availableInterfaces.slice(0, 1);
      }
      error = '';
    } catch { error = tr('usageHistory.couldNotReadUsageHistory', 'Could not read usage history.'); }
    finally { loading = false; }
  }
  onMount(load);

  function togglePickedIface(name: string) {
    pickedIfaces = pickedIfaces.includes(name)
      ? pickedIfaces.filter((x) => x !== name)
      : [...pickedIfaces, name];
  }

  async function saveVnstatIfaces() {
    if (!pickedIfaces.length || vnBusy) return;
    vnBusy = true;
    try {
      await configureVnstatInterfaces(pickedIfaces);
      toast(tr('usageHistory.monitoringViaVnstat2', 'Monitoring {v} via vnstat2', { v: pickedIfaces.join(', ') }));
      editingIfaces = false;
      await load();
    } catch (e) {
      toast(errorText(e, tr('usageHistory.couldNotUpdateVnstatInterfaces', 'Could not update vnstat interfaces.')), 'error');
    } finally {
      vnBusy = false;
    }
  }

  $: series = vnstat?.[span] ?? [];
  // Cards for the same four periods as the chart: the current day/week/month/year (latest entry).
  const card = (label: string, p: { rx: number; tx: number } | undefined) => ({ label, rx: p?.rx ?? 0, tx: p?.tx ?? 0 });
  const latest = (list: UsagePoint[]) => list[list.length - 1];
  $: periodTotals = vnstat
    ? [
        card('Today', vnstat.today),
        card('This week', latest(vnstat.weeks)),
        card('This month', vnstat.month),
        card('This year', latest(vnstat.years))
      ]
    : [];
  $: peak = series.reduce((m: number, p: UsagePoint) => Math.max(m, p.rx + p.tx), 0) || 1;
  const pct = (v: number) => Math.max(0, Math.round((v / peak) * 100));

  function exportCsv() {
    const lines = ['period,download_bytes,upload_bytes,total_bytes'];
    for (const p of series) lines.push(`${p.label},${p.rx},${p.tx},${p.rx + p.tx}`);
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `usage-${span}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>{tr('usageHistory.howMuchDataYourInternet', 'How much data your internet and your devices have used over time.')}</p></div>
  {#if vnstat?.installed && series.length}
    <button class="btn" on:click={exportCsv}>{tr('common.exportCsv', 'Export CSV')}</button>
  {/if}
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:140px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit-text);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>{tr('usageHistory.internetUsage', 'Internet usage')}</h2>
      <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
        <span class="sub" style="margin:0">{vnstat?.installed ? (vnstat.iface || vnstat.trackedInterfaces[0] || tr('usageHistory.vnstat2Ready', 'vnstat2 ready')) : tr('usageHistory.vnstat', 'vnstat')}</span>
        {#if vnstat?.installed && !$session.readOnly && vnstat.availableInterfaces.length}
          <button class="btn sm ghost" type="button" on:click={() => (editingIfaces = !editingIfaces)}>
            {editingIfaces ? tr('usageHistory.hideInterfaces', 'Hide interfaces') : tr('usageHistory.interfaces', 'Interfaces')}
          </button>
        {/if}
      </div>
    </div>
    <div class="panel-b">
      {#if !vnstat?.installed}
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px">
          <p class="hint" style="margin:0">{tr('common.installThe', 'Install the')} <span class="mono">{tr('usageHistory.vnstat2', 'vnstat2')}</span> {tr('usageHistory.or', '(or')} <span class="mono">{tr('usageHistory.vnstat', 'vnstat')}</span>{tr('usageHistory.packageToKeepAHistory', ') package to keep a history of internet data use across reboots.')}</p>
          {#if !$session.readOnly}<button class="btn sm primary" type="button" on:click={() => go('software')}>{tr('common.openSoftware', 'Open Software ›')}</button>{/if}
        </div>
      {:else}
        {#if editingIfaces || (!vnstat.trackedInterfaces.length && vnstat.dbEmpty)}
          <div class="caution" style="flex-direction:column;align-items:stretch;gap:10px;margin-bottom:16px">
            <div>
              <b>{vnstat.trackedInterfaces.length ? tr('usageHistory.monitoredInterfacesVnstat2', 'Monitored interfaces (vnstat2)') : tr('usageHistory.vnstat2IsInstalledChooseInterfaces', 'vnstat2 is installed — choose interfaces to monitor')}</b>
              <p class="hint" style="margin:4px 0 0">{tr('usageHistory.selectTheWanLanInterfaces', 'Select the WAN/LAN interfaces for')} <span class="mono">{tr('usageHistory.vnstatd', 'vnstatd')}</span> {tr('usageHistory.toTrackIn', 'to track in')} <span class="mono">/etc/config/vnstat</span>.</p>
            </div>
            {#if vnstat.availableInterfaces.length}
              <div style="display:flex;flex-wrap:wrap;gap:8px">
                {#each vnstat.availableInterfaces as iface, ki (ki)}
                  <button
                    type="button"
                    class="btn sm {pickedIfaces.includes(iface) ? 'primary' : 'ghost'}"
                    style="min-width:auto"
                    disabled={vnBusy || $session.readOnly}
                    on:click={() => togglePickedIface(iface)}
                  >{iface}</button>
                {/each}
              </div>
              {#if !$session.readOnly}
                <div style="display:flex;justify-content:flex-end;gap:8px">
                  <button class="btn sm primary" type="button" disabled={!pickedIfaces.length || vnBusy} on:click={saveVnstatIfaces}>
                    {vnBusy ? tr('common.applying', 'Applying…') : (vnstat.trackedInterfaces.length ? tr('usageHistory.saveRestartVnstat', 'Save & restart vnstat') : tr('usageHistory.startMonitoring', 'Start monitoring'))}
                  </button>
                </div>
              {/if}
            {:else}
              <p class="hint" style="margin:0">{tr('usageHistory.noActiveNetworkInterfacesDetected', 'No active network interfaces detected yet.')}</p>
            {/if}
          </div>
        {/if}

        {#if vnstat.dbEmpty || !series.length}
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px">
            <p class="hint" style="margin:0">
              {#if vnstat.trackedInterfaces.length}
                {tr('usageHistory.tracking', 'Tracking')} <span class="mono">{vnstat.trackedInterfaces.join(', ')}</span> {tr('usageHistory.waitingFor', '— waiting for')} <span class="mono">{tr('usageHistory.vnstatd', 'vnstatd')}</span> {tr('usageHistory.toRecordItsFirstSample', 'to record its first sample (updates every few minutes).')}
              {:else}
                {tr('usageHistory.selectAnInterfaceAboveAnd', 'Select an interface above and click')} <b>{tr('usageHistory.startMonitoring', 'Start monitoring')}</b> {tr('usageHistory.toInitializeTheVnstatDatabase', 'to initialize the vnStat database.')}
              {/if}
            </p>
            <button class="btn sm" type="button" on:click={load}><Icon name="i-refresh" size={14} /> {tr('common.refresh', 'Refresh')}</button>
          </div>
        {:else}
          <div class="tiles uh-tiles" style="max-width:960px;margin:0 auto 18px">
            {#each periodTotals as t (t.label)}
              <div class="tile">
                <div class="k">{t.label}</div>
                <div class="v" style="font-size:17px;margin-top:10px">{formatBytes(t.rx + t.tx)}</div>
                <div class="hint mono" style="margin-top:4px"><span class="uh-dn">↓ {formatBytes(t.rx)}</span> · <span class="uh-up">↑ {formatBytes(t.tx)}</span></div>
              </div>
            {/each}
          </div>

          <div class="seg" role="tablist" style="margin:0 auto 10px">
            {#each SPANS as sp, ki (ki)}
              <button role="tab" aria-selected={span === sp.id} class:active={span === sp.id} on:click={() => (span = sp.id)}>{sp.label}</button>
            {/each}
          </div>
          <div class="hint" style="display:flex;justify-content:center;gap:14px;margin-bottom:14px">
            <span><i class="lg" style="background:var(--rate-down)"></i> {tr('common.download', 'Download')}</span>
            <span><i class="lg" style="background:var(--rate-up)"></i> {tr('common.upload', 'Upload')}</span>
          </div>

          <div class="chart" role="group" aria-label={tr('usageHistory.dataUsedPerPeriod', 'Data used per period')}>
            {#each series as p, idx (idx)}
              <button type="button" class="bar-wrap has-tip" aria-label={`${p.label}: download ${formatBytes(p.rx)}, upload ${formatBytes(p.tx)}`}>
                <BarTip label={`${p.label} · ${formatBytes(p.rx + p.tx)}`} down={formatBytes(p.rx)} up={formatBytes(p.tx)} align={tipAlign(idx, series.length)} />
                <div class="bar">
                  <i class="tx" style="height:{pct(p.tx)}%"></i>
                  <i class="rx" style="height:{Math.max(1, pct(p.rx))}%"></i>
                </div>
                <span class="bl">{series.length > 14 && idx % 2 === 1 ? '' : p.label}</span>
              </button>
            {/each}
          </div>
        {/if}
      {/if}
    </div>
  </div>

  <div class="panel">
    <div class="panel-h"><h2>{tr('usageHistory.byDevice', 'By device')}<Help text={tr('usageHistory.dataUsedPerDeviceFor', 'Data used per device for the current period via nlbwmon.')} /></h2><span class="sub">{tr('usageHistory.nlbwmon', 'nlbwmon')}</span></div>
    {#if !perdev?.installed}
      <div class="panel-b"><p class="hint" style="margin:0">{tr('common.installThe', 'Install the')} <span class="mono">{tr('usageHistory.nlbwmon', 'nlbwmon')}</span> {tr('usageHistory.packageToSeeHowMuch', 'package to see how much each device has used.')}</p></div>
    {:else if !perdev.rows.length}
      <div class="panel-b"><p class="hint" style="margin:0">{tr('usageHistory.noPerDeviceUsageRecorded', 'No per-device usage recorded yet.')}</p></div>
    {:else}
      <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
        <thead><tr><th>{tr('common.device', 'Device')}</th><th>{tr('common.download', 'Download')}</th><th>{tr('common.upload', 'Upload')}</th><th>{tr('usageHistory.total', 'Total')}</th></tr></thead>
        <tbody>
          {#each perdev.rows as r, ki (ki)}
            <tr>
              <td><div class="cname"><span><b>{r.name}</b>{#if (r.ip || r.mac) !== r.name}<small class="mono">{r.ip || r.mac}</small>{/if}</span></div></td>
              <td class="mono">{formatBytes(r.rx)}</td>
              <td class="mono">{formatBytes(r.tx)}</td>
              <td class="mono"><b>{formatBytes(r.rx + r.tx)}</b></td>
            </tr>
          {/each}
        </tbody>
      </table></div>
      <div class="mcard-list">
        {#each perdev.rows as r, ki (ki)}
          <div class="mcard">
            <div class="mcard-h">
              <div><b>{r.name}</b>{#if (r.ip || r.mac) !== r.name}<div class="hint mono">{r.ip || r.mac}</div>{/if}</div>
              <span class="chip mono"><b>{formatBytes(r.rx + r.tx)}</b></span>
            </div>
            <div class="mcard-meta mono">
              <span>↓ {formatBytes(r.rx)}</span>
              <span>↑ {formatBytes(r.tx)}</span>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>

  <LuciMap maxWidth="none" rows={[
    { what: 'Monthly / daily WAN usage (vnstat) & per-device traffic totals (nlbwmon) (read-only)', luci: 'Status → Traffic Monitor → Graphs (vnstat, luci-app-vnstat2) · Services → Bandwidth Monitor (nlbwmon)', config: '/etc/config/vnstat · /etc/config/nlbwmon' }
  ]} />
{/if}

<style>
  .chart { display: flex; align-items: flex-end; gap: 5px; height: 170px; padding: 8px 2px 0; overflow-x: auto; }
  .bar-wrap { all: unset; position: relative; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; gap: 6px; min-width: 24px; flex: 1; }
  .bar { width: 100%; max-width: 28px; height: 135px; display: flex; flex-direction: column; justify-content: flex-end; }
  .bar i { width: 100%; display: block; transition: height .3s; }
  .bar i.tx { background: var(--rate-up); border-radius: 4px 4px 0 0; }
  .bar i.rx { background: var(--rate-down); border-radius: 2px 2px 0 0; }
  .uh-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); }
  .uh-dn { color: var(--rate-down-text); }
  .uh-up { color: var(--rate-up); }
  .bl { font-size: 11px; color: var(--muted); white-space: nowrap; height: 15px; }
</style>
