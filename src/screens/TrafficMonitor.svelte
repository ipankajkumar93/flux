<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import { pageMeta, goSub, subPath } from '../lib/stores';
  import { onMount, onDestroy, untrack } from 'svelte';
  import { getDevices, getWan } from '../lib/net';
  import { theme } from '../lib/stores';
  import LuciMap from '../components/LuciMap.svelte';
  import Loading from '../components/Loading.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import TrafficStats from '../components/traffic/TrafficStats.svelte';
  import TrafficTable from '../components/traffic/TrafficTable.svelte';
  import {
    TRAFFIC_SAMPLES as N,
    chartMax,
    fade,
    hoverIndexAt,
    hoverText,
    sampleRates,
    topRows,
    zeros,
    type Counters,
    type TrafficHistory,
    type TrafficRow
  } from '../lib/trafficMonitorView';

  /** Poll period, shared by the timer and its <AutoRefreshBadge> countdown. */
  const SAMPLE_MS = 1000;
  const PAD_L = 52;
  const PAD_R = 12;

  // Chart series live outside Svelte state: only the canvas reads them.
  const history = new Map<string, TrafficHistory>();
  let down: number[] = zeros();
  let up: number[] = zeros();
  let dispDown: number[] = zeros();
  let dispUp: number[] = zeros();
  let tweenRaf = 0;
  let hasDrawnInitial = false;
  let hoverIdx: number | null = null;
  let prev: Counters = new Map();
  let prevTs = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let sampling = false;

  let curDown = $state(0);
  let curUp = $state(0);
  let peak = $state(0);
  let wanDev = $state('');
  /** Shown when the address names no interface (or one this router does not have): the internet port. */
  let preferred = $state('');
  let names = $state<string[]>([]);
  const selected = $derived.by(() => {
    const want = $subPath[0];
    return want && (!names.length || names.includes(want)) ? want : preferred;
  });
  let rows = $state<TrafficRow[]>([]);
  let error = $state('');
  let lastSampleAt = $state(0);
  let canvas = $state<HTMLCanvasElement>();

  function css(v: string) {
    return getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  }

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

      const { next, table } = sampleRates(devs, prev, dt, history);
      prev = next;
      prevTs = now;

      names = table.map((x) => x.name);
      if (!preferred) preferred = wanDev || table[0]?.name || '';
      rows = topRows(table);
      error = '';
      lastSampleAt = Date.now(); // wall-clock for the badge's "Last updated" (now is performance.now())
      showSelected(false);
    } catch {
      error = tr('trafficMonitor.couldNotReadTrafficCounters', 'Could not read traffic counters from the router.');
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
    const startDown = [...dispDown];
    const startUp = [...dispUp];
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
    const prevD = dispDown.length === N ? dispDown : zeros();
    const prevU = dispUp.length === N ? dispUp : zeros();
    if (h) {
      down = h.down;
      up = h.up;
      peak = h.peak;
      // History series always hold N samples, so index N - 1 exists.
      curDown = h.down[N - 1]!;
      curUp = h.up[N - 1]!;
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
      dispDown = [...prevD.slice(1), prevD[N - 1]!];
      dispUp = [...prevU.slice(1), prevU[N - 1]!];
    } else {
      down = zeros();
      up = zeros();
      dispDown = zeros();
      dispUp = zeros();
      peak = 0;
      curDown = 0;
      curUp = 0;
      draw();
      return;
    }
    animateGraph();
  }

  const isWan = $derived(!!selected && selected === wanDev);
  $effect(() => {
    if ($theme && canvas) requestAnimationFrame(draw);
  });

  const select = (name: string) => {
    if (name !== selected) goSub([name]);
  };
  $effect(() => {
    void selected;
    untrack(() => showSelected(true));
  });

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

    const padB = 22;
    const padT = 12;
    const gw = W - PAD_L - PAD_R;
    const gh = H - padT - padB;
    ctx.clearRect(0, 0, W, H);
    const maxV = chartMax(dispDown, dispUp);
    ctx.font = "11.5px 'Inter', sans-serif";
    ctx.textBaseline = 'middle';
    const line = css('--line');
    const muted = css('--muted');
    const ink = css('--ink');

    for (let i = 0; i <= 4; i++) {
      const y = padT + gh * (i / 4);
      ctx.strokeStyle = line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAD_L, y);
      ctx.lineTo(W - PAD_R, y);
      ctx.stroke();
      ctx.fillStyle = muted;
      ctx.textAlign = 'right';
      const v = maxV * (1 - i / 4);
      ctx.fillText(v < 10 && v % 1 !== 0 ? v.toFixed(1) : String(Math.round(v)), PAD_L - 8, y);
    }
    ctx.textAlign = 'center';
    ctx.fillStyle = muted;
    ctx.fillText('now', W - PAD_R - 14, H - 8);
    ctx.fillText('-60s', PAD_L + 14, H - 8);

    const X = (i: number) => PAD_L + gw * (i / (N - 1));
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

    const series = (arr: number[], stroke: string, top: number, bottom: number) => {
      ctx.beginPath();
      traceSmooth(arr);
      ctx.lineTo(X(N - 1), padT + gh);
      ctx.lineTo(X(0), padT + gh);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, padT, 0, padT + gh);
      g.addColorStop(0, fade(stroke, top));
      g.addColorStop(1, fade(stroke, bottom));
      ctx.fillStyle = g;
      ctx.fill();
      ctx.beginPath();
      traceSmooth(arr);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.25;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(X(N - 1), Y(arr[N - 1]!), 3.5, 0, 7);
      ctx.fillStyle = stroke;
      ctx.fill();
    };
    series(dispDown, css('--rate-down'), 0.44, 0.14);
    series(dispUp, css('--rate-up'), 0.42, 0.12);

    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < N) {
      const hx = X(hoverIdx);
      ctx.strokeStyle = muted;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, padT + gh);
      ctx.stroke();
      ctx.setLineDash([]);
      const right = hoverIdx > N * 0.6;
      ctx.fillStyle = ink;
      ctx.textAlign = right ? 'right' : 'left';
      ctx.fillText(hoverText(hoverIdx, down, up), right ? hx - 8 : hx + 8, padT + 10);
    }
  }

  function onPointerMove(e: MouseEvent) {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    hoverIdx = hoverIndexAt(e.clientX, rect.left, rect.width, PAD_L, PAD_R);
    draw();
  }

  onMount(() => {
    void sample();
    timer = setInterval(sample, SAMPLE_MS);
  });
  $effect(() => {
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);
    return () => ro.disconnect();
  });
  onDestroy(() => {
    clearInterval(timer);
    if (tweenRaf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(tweenRaf);
  });
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('trafficMonitor.liveSpeedOfEachNetwork', 'Live speed of each network interface, updated every second. Point at or tap the chart for exact readings.')}</p>
  </div>
</div>

{#if error}
  <div class="panel"><div class="panel-b u-c-crit-text">{error}</div></div>
{:else if !lastSampleAt}
  <Loading />
{:else}
  <TrafficStats {curDown} {curUp} {peak} {selected} {isWan} />

  <div class="panel">
    <div class="panel-h head-mid">
      <h2>{tr('trafficMonitor.throughput', 'Throughput')}</h2>
      <div class="mid">
        {#if rows.length}
          <div class="seg u-m-0" use:tabStrip role="tablist" aria-label={tr('trafficMonitor.selectInterface', 'Select interface')}>
            {#each rows.slice(0, 6) as r (r.name)}
              <button type="button" class:active={r.name === selected} onclick={() => select(r.name)}>{r.name}</button>
            {/each}
          </div>
        {/if}
      </div>
      <div class="u-flex u-items-center u-gap-8 u-ml-auto">
        <span class="sub">{tr('trafficMonitor.last60SMbps', 'last 60 s · Mbps')}</span>
        <AutoRefreshBadge intervalMs={SAMPLE_MS} active={true} updatedAt={lastSampleAt} />
      </div>
    </div>
    <div class="chartwrap">
      <canvas
        bind:this={canvas}
        class="u-w-100p u-h-260 u-touch-action-pan-y"
        onpointermove={onPointerMove}
        onpointerdown={onPointerMove}
        onpointerleave={() => {
          hoverIdx = null;
          draw();
        }}
      ></canvas>
    </div>
  </div>

  <TrafficTable {rows} {selected} onSelect={select} />
{/if}

<LuciMap
  maxWidth="none"
  rows={[
    {
      what: 'Realtime interface throughput & packet counters (read-only)',
      luci: 'Status → Realtime Graphs → Bandwidth'
    }
  ]}
/>
