<script lang="ts">
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadVnstat, loadPerDevice, type VnstatData, type PerDeviceData, type UsagePoint } from '../lib/history';
  import { formatBytes } from '../lib/net';

  let vnstat: VnstatData | null = null;
  let perdev: PerDeviceData | null = null;
  let loading = true;
  let error = '';
  let span: 'days' | 'months' = 'days';

  async function load() {
    loading = true;
    try {
      [vnstat, perdev] = await Promise.all([
        loadVnstat().catch(() => ({ installed: false, iface: '', today: { rx: 0, tx: 0 }, month: { rx: 0, tx: 0 }, days: [], months: [] } as VnstatData)),
        loadPerDevice().catch(() => ({ installed: false, rows: [] } as PerDeviceData))
      ]);
      error = '';
    } catch { error = 'Could not read usage history.'; }
    finally { loading = false; }
  }
  onMount(load);

  $: series = (span === 'days' ? vnstat?.days : vnstat?.months) ?? [];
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
  <div><div class="breadcrumb">Traffic &amp; QoS</div><h1>Usage History</h1><p>How much data your internet and your devices have used over time.</p></div>
  {#if vnstat?.installed && series.length}
    <button class="btn" on:click={exportCsv}>Export CSV</button>
  {/if}
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:140px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h"><h2>Internet usage</h2><span class="sub">{vnstat?.installed ? (vnstat.iface || 'wan') : 'vnstat'}</span></div>
    <div class="panel-b">
      {#if !vnstat?.installed}
        <p class="hint" style="margin:0">Install the <span class="mono">vnstat2</span> (or <span class="mono">vnstat</span>) package to keep a history of internet data use across reboots.</p>
      {:else}
        <div class="tiles uh-tiles" style="max-width:460px;margin:0 auto 18px">
          <div class="tile"><div class="k">Today</div><div class="v" style="font-size:17px;margin-top:10px">{formatBytes(vnstat.today.rx + vnstat.today.tx)}</div><div class="hint mono" style="margin-top:4px">↓ {formatBytes(vnstat.today.rx)} · ↑ {formatBytes(vnstat.today.tx)}</div></div>
          <div class="tile"><div class="k">This month</div><div class="v" style="font-size:17px;margin-top:10px">{formatBytes(vnstat.month.rx + vnstat.month.tx)}</div><div class="hint mono" style="margin-top:4px">↓ {formatBytes(vnstat.month.rx)} · ↑ {formatBytes(vnstat.month.tx)}</div></div>
        </div>

        <div class="seg" role="tablist" style="margin:0 auto 10px">
          <button class:active={span === 'days'} on:click={() => (span = 'days')}>Daily</button>
          <button class:active={span === 'months'} on:click={() => (span = 'months')}>Monthly</button>
        </div>
        <div class="hint" style="display:flex;justify-content:center;gap:14px;margin-bottom:14px">
          <span><i class="lg" style="background:var(--accent)"></i> Download</span>
          <span><i class="lg" style="background:var(--good)"></i> Upload</span>
        </div>

        {#if series.length}
          <div class="chart" role="img" aria-label="Usage stacked bar chart">
            {#each series as p, idx}
              <div class="bar-wrap" title={`${p.label}: ${formatBytes(p.rx + p.tx)} (↓${formatBytes(p.rx)} ↑${formatBytes(p.tx)})`}>
                <div class="bar">
                  <i class="tx" style="height:{pct(p.tx)}%"></i>
                  <i class="rx" style="height:{Math.max(1, pct(p.rx))}%"></i>
                </div>
                <span class="bl">{series.length > 14 && idx % 2 === 1 ? '' : p.label}</span>
              </div>
            {/each}
          </div>
        {:else}
          <p class="hint" style="margin:0">No data recorded yet — check back after some traffic has flowed.</p>
        {/if}
      {/if}
    </div>
  </div>

  <div class="panel">
    <div class="panel-h"><h2>By device<Help text="Data used per device for the current period via nlbwmon." /></h2><span class="sub">nlbwmon</span></div>
    {#if !perdev?.installed}
      <div class="panel-b"><p class="hint" style="margin:0">Install the <span class="mono">nlbwmon</span> package to see how much each device has used.</p></div>
    {:else if !perdev.rows.length}
      <div class="panel-b"><p class="hint" style="margin:0">No per-device usage recorded yet.</p></div>
    {:else}
      <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
        <thead><tr><th>Device</th><th>Download</th><th>Upload</th><th>Total</th></tr></thead>
        <tbody>
          {#each perdev.rows as r}
            <tr>
              <td><div class="cname"><span><b>{r.name}</b><small class="mono">{r.ip || r.mac}</small></span></div></td>
              <td class="mono">{formatBytes(r.rx)}</td>
              <td class="mono">{formatBytes(r.tx)}</td>
              <td class="mono"><b>{formatBytes(r.rx + r.tx)}</b></td>
            </tr>
          {/each}
        </tbody>
      </table></div>
      <div class="mcard-list">
        {#each perdev.rows as r}
          <div class="mcard">
            <div class="mcard-h">
              <div><b>{r.name}</b><div class="hint mono">{r.ip || r.mac}</div></div>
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
    { what: 'Monthly / daily WAN usage (vnstat) & per-device traffic totals (nlbwmon) (read-only)', luci: 'Status → Traffic Monitor / Bandwidth Monitor', config: '/etc/config/vnstat · /etc/config/nlbwmon' }
  ]} />
{/if}

<style>
  .chart { display: flex; align-items: flex-end; gap: 5px; height: 170px; padding: 8px 2px 0; overflow-x: auto; }
  .bar-wrap { display: flex; flex-direction: column; align-items: center; gap: 6px; min-width: 22px; flex: 1; }
  .bar { width: 100%; max-width: 28px; height: 135px; display: flex; flex-direction: column; justify-content: flex-end; }
  .bar i { width: 100%; display: block; transition: height .3s; }
  .bar i.tx { background: var(--good); border-radius: 4px 4px 0 0; }
  .bar i.rx { background: linear-gradient(180deg, var(--accent), var(--accent-deep)); border-radius: 2px 2px 0 0; }
  .uh-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); }
  .bl { font-size: 11px; color: var(--muted); white-space: nowrap; height: 15px; }
</style>
