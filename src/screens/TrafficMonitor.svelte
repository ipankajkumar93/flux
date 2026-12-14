<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import { getDevices, getWan, formatBytes } from '../lib/net';
  import { theme } from '../lib/stores';
  import LuciMap from '../components/LuciMap.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';

  /** Poll period, shared by the timer and its <AutoRefreshBadge> countdown. */
  const SAMPLE_MS = 1000;

  const N = 60;
  type History = { down: number[]; up: number[]; peak: number };
  const history = new Map<string, History>();
  let down: number[] = Array(N).fill(0);
  let up: number[] = Array(N).fill(0);
  let dispDown: number[] = Array(N).fill(0);
  let dispUp: number[] = Array(N).fill(0);
  let startDown: number[] = Array(N).fill(0);
  let startUp: number[] = Array(N).fill(0);
  let tweenRaf = 0;
  let hasDrawnInitial = false;
  let curDown = 0, curUp = 0, peak = 0;
  let wanDev = '';
  let selected = '';
  let rows: { name: string; down: number; up: number; total: number }[] = [];
  let error = '';

  let prev = new Map<string, { rx: number; tx: number }>();
  let prevTs = 0;
  let lastSampleAt = 0;
  let canvas: HTMLCanvasElement;
  let timer: ReturnType<typeof setInterval> | undefined;
  let hoverIdx: number | null = null;

  function css(v: string) {
    return getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  }

  function fmtRate(mbps: number): { val: string; unit: string } {
    if (mbps >= 1000) return { val: (mbps / 1000).toFixed(2), unit: 'Gbps' };
    if (mbps < 1 && mbps > 0) return { val: Math.round(mbps * 1000).toString(), unit: 'Kbps' };
    return { val: mbps.toFixed(1), unit: 'Mbps' };
  }

  let sampling = false;
  async function sample() {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (sampling) return;
    sampling = true;
    try {
      const tReqStart = performance.now();
      if (!wanDev) wanDev = (await getWan()).device || '';
      const devs = await getDevices();
      const now = (tReqStart + performance.now()) / 2;
      const dt = prevTs ? (now - prevTs) / 1000 : 0;
      if (prevTs && dt < 0.35) return;

      const next = new Map<string, { rx: number; tx: number }>();
      const table: typeof rows = [];

      for (const d of devs) {
        next.set(d.name, { rx: d.rxBytes, tx: d.txBytes });
        const p = prev.get(d.name);
        let dMbps = 0, uMbps = 0;
        if (p && dt > 0) {
          dMbps = Math.max(0, ((d.rxBytes - p.rx) * 8) / dt / 1e6);
          uMbps = Math.max(0, ((d.txBytes - p.tx) * 8) / dt / 1e6);
        }
        table.push({ name: d.name, down: dMbps, up: uMbps, total: d.rxBytes + d.txBytes });

        const h = history.get(d.name) ?? { down: Array(N).fill(0), up: Array(N).fill(0), peak: 0 };
        if (p) {
          h.down = [...h.down.slice(1), dMbps];
          h.up = [...h.up.slice(1), uMbps];
          h.peak = Math.max(h.peak, dMbps);
        }
        history.set(d.name, h);
      }
      prev = next; prevTs = now;

      if (!selected) selected = wanDev || table[0]?.name || '';
      rows = table.filter((r) => r.total > 0).sort((a, b) => b.total - a.total).slice(0, 10);
      error = '';
      lastSampleAt = Date.now(); // wall-clock for the badge's "Last updated" (now is performance.now())
      showSelected(false);
    } catch {
      error = 'Could not read traffic counters from the router.';
    } finally {
      sampling = false;
    }
  }

  function animateGraph() {
    if (tweenRaf) cancelAnimationFrame(tweenRaf);
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof requestAnimationFrame === 'undefined') {
      dispDown = [...down];
      dispUp = [...up];
      draw();
      return;
    }
    startDown = [...dispDown];
    startUp = [...dispUp];
    const t0 = performance.now();
    const DUR = 420;
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / DUR);
      const e = 1 - Math.pow(1 - p, 3);
      // startDown/startUp are copies of dispDown/dispUp, which hold N entries like down/up, so index i is in range.
      dispDown = down.map((v, i) => startDown[i]! + (v - startDown[i]!) * e);
      dispUp = up.map((v, i) => startUp[i]! + (v - startUp[i]!) * e);
      draw();
      if (p < 1) tweenRaf = requestAnimationFrame(step);
      else tweenRaf = 0;
    };
    tweenRaf = requestAnimationFrame(step);
  }

  function showSelected(instant = false) {
    const h = history.get(selected);
    const prevD = dispDown.length === N ? dispDown : Array(N).fill(0);
    const prevU = dispUp.length === N ? dispUp : Array(N).fill(0);
    if (h) {
      down = h.down; up = h.up; peak = h.peak;
      // History series always hold N samples, so index N - 1 exists.
      curDown = h.down[N - 1]!; curUp = h.up[N - 1]!;
      const hasData = h.down.some((v) => v > 0) || h.up.some((v) => v > 0);
      if (instant || !hasDrawnInitial || !hasData) {
        if (tweenRaf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(tweenRaf);
        tweenRaf = 0;
        dispDown = [...down];
        dispUp = [...up];
        hasDrawnInitial = hasData;
        draw();
        return;
      }
      // Shift previous displayed points left by 1 so the 60s scroll glides forward smoothly
      dispDown = [...prevD.slice(1), prevD[N - 1]];
      dispUp = [...prevU.slice(1), prevU[N - 1]];
    } else {
      down = Array(N).fill(0); up = Array(N).fill(0);
      dispDown = Array(N).fill(0); dispUp = Array(N).fill(0);
      peak = 0; curDown = 0; curUp = 0;
      draw();
      return;
    }
    animateGraph();
  }

  $: isWan = !!selected && selected === wanDev;
  $: if ($theme && canvas) requestAnimationFrame(draw);

  function select(name: string) {
    selected = name;
    showSelected(true);
  }

  function draw() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.max(320, Math.round(rect.width || 800));
    const H = 260;
    if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
      canvas.width = W * dpr;
      canvas.height = H * dpr;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const padL = 52, padB = 22, padT = 12, padR = 12;
    const gw = W - padL - padR, gh = H - padT - padB;
    ctx.clearRect(0, 0, W, H);
    const rawMax = Math.max(...dispDown, ...dispUp, 0.5);
    const maxV = rawMax < 5 ? Math.max(1, Math.ceil(rawMax)) : Math.ceil(rawMax / 5) * 5;
    ctx.font = "11.5px 'Inter', sans-serif";
    ctx.textBaseline = 'middle';
    const line = css('--line'), muted = css('--muted'), ink = css('--ink');

    for (let i = 0; i <= 4; i++) {
      const y = padT + gh * (i / 4);
      ctx.strokeStyle = line; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.fillStyle = muted; ctx.textAlign = 'right';
      const v = maxV * (1 - i / 4);
      ctx.fillText(v < 10 && v % 1 !== 0 ? v.toFixed(1) : String(Math.round(v)), padL - 8, y);
    }
    ctx.textAlign = 'center'; ctx.fillStyle = muted;
    ctx.fillText('now', W - padR - 14, H - 8);
    ctx.fillText('-60s', padL + 14, H - 8);

    const X = (i: number) => padL + gw * (i / (N - 1));
    const Y = (v: number) => Math.max(padT, Math.min(padT + gh, padT + gh * (1 - v / maxV)));

    // Series passed in hold N entries, so every index used below is in range.
    const traceSmooth = (arr: number[]) => {
      ctx.moveTo(X(0), Y(arr[0]!));
      for (let i = 1; i < N - 1; i++) {
        const xc = (X(i) + X(i + 1)) / 2;
        const yc = (Y(arr[i]!) + Y(arr[i + 1]!)) / 2;
        ctx.quadraticCurveTo(X(i), Y(arr[i]!), xc, yc);
      }
      ctx.quadraticCurveTo(X(N - 2), Y(arr[N - 2]!), X(N - 1), Y(arr[N - 1]!));
    };

    const series = (arr: number[], stroke: string, fillTop: string, fillBottom: string) => {
      ctx.beginPath();
      traceSmooth(arr);
      ctx.lineTo(X(N - 1), padT + gh); ctx.lineTo(X(0), padT + gh); ctx.closePath();
      const g = ctx.createLinearGradient(0, padT, 0, padT + gh);
      g.addColorStop(0, fillTop); g.addColorStop(1, fillBottom);
      ctx.fillStyle = g; ctx.fill();
      ctx.beginPath();
      traceSmooth(arr);
      ctx.strokeStyle = stroke; ctx.lineWidth = 2.25; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke();
      ctx.beginPath(); ctx.arc(X(N - 1), Y(arr[N - 1]!), 3.5, 0, 7); ctx.fillStyle = stroke; ctx.fill();
    };
    series(dispDown, css('--rate-down') || '#16a34a', 'rgba(22,163,74,.44)', 'rgba(22,163,74,.14)');
    series(dispUp, css('--rate-up') || '#2563eb', 'rgba(37,99,235,.42)', 'rgba(37,99,235,.12)');

    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < N) {
      const hx = X(hoverIdx);
      ctx.strokeStyle = muted; ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, padT + gh); ctx.stroke();
      ctx.setLineDash([]);
      // hoverIdx is bounded to 0..N-1 above and down/up hold N entries.
      const d = fmtRate(down[hoverIdx]!), u = fmtRate(up[hoverIdx]!);
      ctx.fillStyle = ink; ctx.textAlign = hoverIdx > N * 0.6 ? 'right' : 'left';
      ctx.fillText(`-${N - 1 - hoverIdx}s  ↓ ${d.val} ${d.unit}  ↑ ${u.val} ${u.unit}`, hoverIdx > N * 0.6 ? hx - 8 : hx + 8, padT + 10);
    }
  }

  function onPointerMove(e: MouseEvent) {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const padL = 52, padR = 12;
    const rel = (e.clientX - rect.left - padL) / Math.max(1, rect.width - padL - padR);
    hoverIdx = Math.max(0, Math.min(N - 1, Math.round(rel * (N - 1))));
    draw();
  }

  onMount(() => {
    sample();
    timer = setInterval(sample, SAMPLE_MS);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => draw()) : null;
    if (ro && canvas) ro.observe(canvas);
    return () => { ro?.disconnect(); };
  });
  onDestroy(() => {
    clearInterval(timer);
    if (tweenRaf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(tweenRaf);
  });

  $: dFmt = fmtRate(curDown);
  $: uFmt = fmtRate(curUp);
  $: pFmt = fmtRate(peak);
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Live speed of each network interface, updated every second. Hover the chart for exact readings.</p>
  </div>
</div>

{#if error}
  <div class="panel"><div class="panel-b" style="color:var(--crit)">{error}</div></div>
{:else}
  <div class="traffic-big">
    <div class="tbox"><div class="k"><span class="ar-badge down" aria-hidden="true">↓</span> {isWan ? 'Download' : 'Received'}</div><div class="v">{dFmt.val}&nbsp;<small>{dFmt.unit}</small></div></div>
    <div class="tbox"><div class="k"><span class="ar-badge up" aria-hidden="true">↑</span> {isWan ? 'Upload' : 'Sent'}</div><div class="v">{uFmt.val}&nbsp;<small>{uFmt.unit}</small></div></div>
    <div class="tbox"><div class="k"><span class="ar-badge down ghost" aria-hidden="true">↓</span> {isWan ? 'Peak download' : 'Peak received'}</div><div class="v">{pFmt.val}&nbsp;<small>{pFmt.unit}</small></div></div>
    <div class="tbox"><div class="k">Interface</div><div class="v" style="font-size:18px">{selected || '—'}</div></div>
  </div>

  <div class="panel">
    <div class="panel-h">
      <h2>Throughput</h2>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        {#if rows.length}
          <div class="seg" role="tablist" aria-label="Select interface" style="margin:0">
            {#each rows.slice(0, 6) as r}
              <button type="button" class:active={r.name === selected} on:click={() => select(r.name)}>{r.name}</button>
            {/each}
          </div>
        {/if}
        <span class="sub">last 60 s · Mbps</span>
        <AutoRefreshBadge intervalMs={SAMPLE_MS} active={true} updatedAt={lastSampleAt} />
      </div>
    </div>
    <div class="chartwrap">
      <canvas
        bind:this={canvas}
        style="width:100%;height:260px;touch-action:pan-y"
        on:pointermove={onPointerMove}
        on:pointerdown={onPointerMove}
        on:pointerleave={() => { hoverIdx = null; draw(); }}
      ></canvas>
    </div>
  </div>

  <div class="panel" style="margin-top:18px">
    <div class="panel-h"><h2>Interfaces <span class="cnt-pill">{rows.length}</span></h2><span class="sub">totals since boot</span></div>
    <div class="tbl-desktop" style="overflow-x:auto">
      <table class="clients">
        <thead><tr><th>Interface</th><th><span class="ar down" aria-hidden="true">↓</span> Received</th><th><span class="ar up" aria-hidden="true">↑</span> Sent</th><th>Total transferred</th></tr></thead>
        <tbody>
          {#each rows as r}
            {@const rd = fmtRate(r.down)}
            {@const ru = fmtRate(r.up)}
            <tr class:sel={r.name === selected} on:click={() => select(r.name)}>
              <td class="mono"><button class="ifname" aria-pressed={r.name === selected}>{r.name}</button></td>
              <td class="mono">{rd.val} {rd.unit}</td>
              <td class="mono">{ru.val} {ru.unit}</td>
              <td class="mono">{formatBytes(r.total)}</td>
            </tr>
          {/each}
          {#if !rows.length}
            <tr><td colspan="4" style="color:var(--muted);padding:22px">Collecting counters…</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
    <div class="mcard-list">
      {#each rows as r}
        {@const rd = fmtRate(r.down)}
        {@const ru = fmtRate(r.up)}
        <button type="button" class="mcard" class:sel={r.name === selected} on:click={() => select(r.name)} style="text-align:left;cursor:pointer;font:inherit">
          <div class="mcard-h">
            <b class="mono">{r.name}</b>
            <span class="chip mono">{formatBytes(r.total)}</span>
          </div>
          <div class="mcard-meta mono">
            <span><span class="ar down" aria-hidden="true">↓</span><span class="sr-only">Received</span> {rd.val} {rd.unit}</span>
            <span><span class="ar up" aria-hidden="true">↑</span><span class="sr-only">Sent</span> {ru.val} {ru.unit}</span>
          </div>
        </button>
      {/each}
      {#if !rows.length}<div class="mcard-empty">Collecting counters…</div>{/if}
    </div>
  </div>
{/if}

<LuciMap maxWidth="none" rows={[
  { what: 'Realtime interface throughput & packet counters (read-only)', luci: 'Status → Realtime Graphs → Bandwidth' }
]} />

<style>
  .ifname { background: none; border: 0; padding: 0; color: inherit; font: inherit; font-weight: 600; cursor: pointer; }
</style>
