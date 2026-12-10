<script lang="ts">
  // Internet activity graph for the dashboard (console style).
  // Live = last hour sampled while the dashboard is open; 24h/7d come from vnstat when installed.
  import { onMount, onDestroy } from 'svelte';
  import {
    loadWanHistory, liveSamples, outageIntervals, intervalsInRange, niceAxis, fmtAxis, fmtMbps,
    type RatePoint, type WanHistory
  } from '../lib/wanHistory';
  import type { WanEvent } from '../lib/monitor';
  import { go } from '../lib/stores';

  export let wanDevice = '';
  export let events: WanEvent[] = [];
  export let liveTick = 0;
  export let monitorAvailable = false;

  type Range = 'live' | 'day' | 'week';
  let range: Range = 'live';
  let showRx = true;
  let showTx = true;
  let history: WanHistory = { available: false, iface: '', fiveMin: [], hourly: [] };
  let historyLoaded = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let hover: number | null = null;
  let plotEl: HTMLElement | undefined;

  const W = 1000;
  const H = 200;
  const RANGES: { id: Range; label: string; span: number }[] = [
    { id: 'live', label: 'Live', span: 3600 },
    { id: 'day', label: '24h', span: 86400 },
    { id: 'week', label: '7d', span: 7 * 86400 },
  ];

  async function refreshHistory() {
    if (typeof document !== 'undefined' && document.hidden) return;
    history = await loadWanHistory(wanDevice);
    historyLoaded = true;
  }
  onMount(() => {
    void refreshHistory();
    timer = setInterval(refreshHistory, 5 * 60 * 1000);
  });
  onDestroy(() => clearInterval(timer));

  // Re-evaluated whenever a new live sample arrives (liveTick) or the range changes.
  $: now = liveTick >= 0 ? Math.floor(Date.now() / 1000) : 0;
  // Live grows with the collected samples (5 min → 1 h) so a fresh page isn't a sliver at the right edge.
  $: liveAll = liveTick >= 0 ? liveSamples() : [];
  $: liveElapsed = liveAll.length ? now - liveAll[0].ts : 0;
  $: span = range === 'live'
    ? Math.min(3600, Math.max(300, Math.ceil(liveElapsed / 300) * 300))
    : RANGES.find((r) => r.id === range)!.span;
  $: from = now - span;
  $: points = ((): RatePoint[] => {
    const src = range === 'live' ? liveAll : range === 'day' ? history.fiveMin : history.hourly;
    return src.filter((p) => p.ts >= from && p.ts <= now);
  })();
  $: axis = niceAxis(Math.max(0, ...points.map((p) => Math.max(showRx ? p.rxMbps : 0, showTx ? p.txMbps : 0))) * 1.05);
  $: yMax = axis.max;
  const x = (ts: number) => ((ts - from) / span) * W;
  const y = (v: number) => H - (Math.min(v, yMax) / yMax) * H;
  function linePath(pts: RatePoint[], key: 'rxMbps' | 'txMbps'): string {
    return pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.ts).toFixed(1)} ${y(p[key]).toFixed(1)}`).join(' ');
  }
  function areaPath(pts: RatePoint[], key: 'rxMbps' | 'txMbps'): string {
    if (pts.length < 2) return '';
    return `${linePath(pts, key)} L${x(pts[pts.length - 1].ts).toFixed(1)} ${H} L${x(pts[0].ts).toFixed(1)} ${H} Z`;
  }
  $: rxLine = points.length > 1 ? linePath(points, 'rxMbps') : '';
  $: txLine = points.length > 1 ? linePath(points, 'txMbps') : '';
  $: rxArea = areaPath(points, 'rxMbps');
  $: txArea = areaPath(points, 'txMbps');
  $: yTicks = [1, 0.75, 0.5, 0.25, 0].map((f) => ({ f, v: yMax * f }));
  $: xLabels = ((): { pos: number; text: string }[] => {
    // 24h: every 6 hours on the clock; 7d: every midnight. Live: evenly spaced minutes.
    if (range !== 'live') {
      const stepH = range === 'day' ? 6 : 24;
      const d = new Date(from * 1000);
      d.setMinutes(0, 0, 0);
      d.setHours(Math.ceil((d.getHours() + (from * 1000 > d.getTime() ? 1 : 0)) / stepH) * stepH);
      const out: { pos: number; text: string }[] = [];
      for (let t = Math.floor(d.getTime() / 1000); t < now - span * 0.06; ) {
        const pos = (t - from) / span;
        if (pos > 0.04) {
          const dt = new Date(t * 1000);
          out.push({ pos, text: range === 'day'
            ? dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : dt.toLocaleDateString([], { weekday: 'short', day: 'numeric' }) });
        }
        const nx = new Date(t * 1000);
        nx.setHours(nx.getHours() + stepH);
        t = Math.floor(nx.getTime() / 1000);
      }
      return [...out, { pos: 1, text: 'Now' }];
    }
    const n = 5;
    return Array.from({ length: n }, (_, i) => {
      const ts = from + (span * i) / (n - 1);
      const d = new Date(ts * 1000);
      const text = i === n - 1 ? 'Now'
        : range === 'live' ? `−${Math.round((now - ts) / 60)} min`
        : range === 'day' ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : d.toLocaleDateString([], { weekday: 'short', day: 'numeric' });
      return { pos: i / (n - 1), text };
    });
  })();
  $: latest = points[points.length - 1] ?? null;
  $: outages = intervalsInRange(outageIntervals(events, now), from, now);
  $: hoverPt = hover != null ? points[hover] ?? null : null;

  function onMove(e: PointerEvent) {
    if (!plotEl || points.length < 2) return;
    const r = plotEl.getBoundingClientRect();
    const ts = from + ((e.clientX - r.left) / r.width) * span;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(points[i].ts - ts) < Math.abs(points[best].ts - ts)) best = i;
    hover = best;
  }
  function fmtTime(ts: number): string {
    const d = new Date(ts * 1000);
    return range === 'week'
      ? d.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
      : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: range === 'live' ? '2-digit' : undefined });
  }
  $: emptyMsg = points.length > 1 ? ''
    : range === 'live' ? 'Collecting live samples — the graph fills in every 5 seconds while this page is open.'
    : !historyLoaded ? 'Loading history…'
    : !history.available ? 'No traffic history yet. Install vnstat and monitor the WAN interface to keep 24-hour and 7-day graphs.'
    : 'Not enough history for this range yet.';
</script>

<section class="panel igraph" aria-labelledby="igraph-h">
  <div class="ig-head">
    <h2 id="igraph-h">Internet Activity</h2>
    <div class="ig-legend">
      <label class="ig-chk"><input type="checkbox" bind:checked={showRx} /><i class="sw rx" aria-hidden="true"></i>Download <b class="mono rx">{latest ? fmtMbps(latest.rxMbps) : '–'} Mbps</b></label>
      <label class="ig-chk"><input type="checkbox" bind:checked={showTx} /><i class="sw tx" aria-hidden="true"></i>Upload <b class="mono tx">{latest ? fmtMbps(latest.txMbps) : '–'} Mbps</b></label>
    </div>
    <div class="ig-range" role="group" aria-label="Time range">
      {#each RANGES as r}
        <button type="button" class:on={range === r.id} aria-pressed={range === r.id} on:click={() => { range = r.id; hover = null; }}>{r.label}</button>
      {/each}
    </div>
  </div>

  <div class="ig-body">
    <div class="ig-y mono" aria-hidden="true">
      {#each yTicks as t}<span style="top:{(1 - t.f) * 100}%">{fmtAxis(t.v)}</span>{/each}
    </div>
    <div
      class="ig-plot"
      bind:this={plotEl}
      role="img"
      aria-label={points.length > 1 ? `Internet traffic, ${RANGES.find((r) => r.id === range)?.label}: latest download ${fmtMbps(latest?.rxMbps ?? 0)} Mbps, upload ${fmtMbps(latest?.txMbps ?? 0)} Mbps, axis up to ${fmtMbps(yMax)} Mbps` : 'Internet traffic graph, no data yet'}
      on:pointermove={onMove}
      on:pointerleave={() => (hover = null)}
    >
      <svg viewBox="0 0 {W} {H}" preserveAspectRatio="none" aria-hidden="true">
        {#each yTicks as t}<line class="grid" x1="0" x2={W} y1={y(t.v)} y2={y(t.v)} />{/each}
        {#each xLabels.filter((l) => l.pos > 0 && l.pos < 1) as l}<line class="grid" y1="0" y2={H} x1={W * l.pos} x2={W * l.pos} />{/each}
        {#if showRx && rxArea}<path class="area rx" d={rxArea} />{/if}
        {#if showTx && txArea}<path class="area tx" d={txArea} />{/if}
        {#if showRx && rxLine}<path class="line rx" d={rxLine} />{/if}
        {#if showTx && txLine}<path class="line tx" d={txLine} />{/if}
        {#if hoverPt}<line class="cross" x1={x(hoverPt.ts)} x2={x(hoverPt.ts)} y1="0" y2={H} />{/if}
      </svg>
      {#if hoverPt}
        <div class="ig-tip" style="left:{(x(hoverPt.ts) / W) * 100}%" class:flip={x(hoverPt.ts) > W * 0.7}>
          <div class="t">{fmtTime(hoverPt.ts)}</div>
          {#if showRx}<div><i class="sw rx"></i>↓ <b class="mono">{fmtMbps(hoverPt.rxMbps)}</b> Mbps</div>{/if}
          {#if showTx}<div><i class="sw tx"></i>↑ <b class="mono">{fmtMbps(hoverPt.txMbps)}</b> Mbps</div>{/if}
        </div>
      {/if}
      {#if emptyMsg}
        <div class="ig-empty">
          <span>{emptyMsg}</span>
          {#if range !== 'live' && historyLoaded && !history.available}<button type="button" class="btn sm" on:click={() => go('usage')}>Set up usage history</button>{/if}
        </div>
      {/if}
    </div>
    <div class="ig-x" aria-hidden="true">
      {#each xLabels as l}<span style="left:{l.pos * 100}%" class:end={l.pos === 1} class:start={l.pos === 0}>{l.text}</span>{/each}
    </div>
  </div>

  <div class="ig-health">
    <span class="lbl">WAN</span>
    <div class="bar" role="img" aria-label={monitorAvailable ? (outages.length ? `${outages.length} outage${outages.length === 1 ? '' : 's'} in this range` : 'No outages in this range') : 'Outage log unavailable'} class:na={!monitorAvailable}>
      {#each outages as o}<i style="left:{o.left * 100}%;width:max(3px,{o.width * 100}%)"></i>{/each}
    </div>
    <span class="cnt">{monitorAvailable ? (outages.length ? `${outages.length} drop${outages.length === 1 ? '' : 's'}` : 'No drops') : 'No log'}</span>
  </div>
</section>

<style>
  .igraph { padding: 12px 16px 12px; }
  .ig-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
  .ig-head h2 { margin: 0; font-size: 13px; font-weight: 600; }
  .ig-legend { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; }
  .ig-chk { display: inline-flex; align-items: center; gap: 7px; height: 28px; padding: 0 10px; border-radius: 4px; background: var(--panel-2); font-size: 12.5px; color: var(--ink-dim); cursor: pointer; }
  .ig-chk input { width: 14px; height: 14px; }
  .ig-chk b { font-weight: 600; }
  .sw { display: inline-block; width: 10px; height: 2px; border-radius: 1px; }
  .sw.rx, .area.rx, .line.rx { --c: var(--rx); }
  .sw.tx, .area.tx, .line.tx { --c: var(--tx); }
  .sw { background: var(--c); }
  b.rx { color: var(--rx); }
  b.tx { color: var(--tx); }
  .ig-range { display: flex; border: 1px solid var(--line); border-radius: 4px; padding: 2px; }
  .ig-range button { font: inherit; font-size: 12.5px; border: 0; background: none; color: var(--muted); padding: 4px 10px; border-radius: 3px; cursor: pointer; }
  .ig-range button:hover { color: var(--ink); background: var(--panel-2); }
  .ig-range button.on { color: var(--accent); background: var(--panel-2); }
  .ig-range button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .ig-body { position: relative; display: grid; grid-template-columns: 40px minmax(0, 1fr); grid-template-rows: 220px 22px; margin-top: 12px; }
  .ig-y { position: relative; grid-row: 1; font-size: 10.5px; color: var(--muted); }
  .ig-y span { position: absolute; right: 8px; transform: translateY(-50%); }
  .ig-plot { position: relative; grid-row: 1; grid-column: 2; touch-action: pan-y; }
  .ig-plot svg { width: 100%; height: 100%; display: block; overflow: visible; }
  .grid { stroke: var(--line-soft); stroke-width: 1; vector-effect: non-scaling-stroke; }
  .area { fill: var(--c); fill-opacity: .12; }
  .line { fill: none; stroke: var(--c); stroke-width: 1.6; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
  .cross { stroke: var(--muted); stroke-dasharray: 3 3; vector-effect: non-scaling-stroke; }
  .ig-x { grid-row: 2; grid-column: 2; position: relative; font-size: 10.5px; color: var(--muted); }
  .ig-x span { position: absolute; top: 6px; transform: translateX(-50%); white-space: nowrap; }
  .ig-x span.start { transform: none; }
  .ig-x span.end { transform: translateX(-100%); }
  .ig-tip { position: absolute; top: 6px; transform: translateX(10px); background: var(--panel-2); border: 1px solid var(--line-strong); border-radius: 4px; padding: 6px 9px; font-size: 12px; line-height: 1.5; white-space: nowrap; pointer-events: none; box-shadow: var(--shadow); }
  .ig-tip.flip { transform: translateX(calc(-100% - 10px)); }
  .ig-tip .t { color: var(--muted); font-size: 11.5px; }
  .ig-tip .sw { margin-right: 5px; vertical-align: middle; }
  .ig-empty { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; text-align: center; padding: 16px; color: var(--muted); font-size: 13px; max-width: 60ch; margin: 0 auto; }
  .ig-health { display: flex; align-items: center; gap: 10px; margin-top: 8px; padding-left: 40px; }
  .ig-health .lbl, .ig-health .cnt { font-size: 11.5px; color: var(--muted); white-space: nowrap; }
  .ig-health .lbl { margin-left: -40px; width: 30px; text-align: right; }
  .bar { position: relative; flex: 1 1 auto; height: 5px; border-radius: 3px; background: var(--good); overflow: hidden; }
  .bar.na { background: var(--line-strong); }
  .bar i { position: absolute; top: 0; bottom: 0; background: var(--crit); }
  @media (max-width: 640px) {
    .ig-body { grid-template-rows: 170px 22px; grid-template-columns: 32px minmax(0, 1fr); }
    .ig-health { padding-left: 32px; }
    .ig-health .lbl { margin-left: -32px; width: 26px; }
    .ig-legend { margin-left: 0; }
  }
</style>
