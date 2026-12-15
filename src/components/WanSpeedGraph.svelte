<script lang="ts" context="module">
  /** Sampling period of the live WAN graph (also drives the Overview "Live" countdown). */
  export const WAN_SAMPLE_MS = 1000;
</script>

<script lang="ts">
  // Compact live WAN throughput graph for the Overview "Speed" card (same look as
  // Traffic & QoS → Live Monitor: smoothed area curves, download green / upload blue).
  //
  // Built so it cannot hang or crash the tab:
  //  * ONE sampler: a self-rescheduling setTimeout (never overlapping setInterval calls), with an
  //    in-flight guard, paused while the tab is hidden, and backing off when the router errors.
  //  * Reads only the WAN device (`network.device status {name}`), not every device.
  //  * The canvas is absolutely positioned inside a fixed-height box, so resizing the canvas can
  //    never change layout and re-trigger the ResizeObserver (no resize feedback loop).
  //  * Drawing is coalesced into at most one requestAnimationFrame; the short ease-in tween is
  //    bounded (420 ms) and cancelled before a new one starts and on destroy.
  //  * Fixed-size ring of 60 numbers per series; colours are read once per theme change.
  import { onMount, onDestroy } from 'svelte';
  import { getDeviceCounters } from '../lib/net';
  import { theme } from '../lib/stores';

  /** Kernel device carrying the WAN (e.g. eth1, pppoe-wan). */
  export let device = '';
  /** Latest rates for the card's numbers (bound by the parent). */
  export let down: number | null = null;
  export let up: number | null = null;
  /** Epoch ms of the last successful sample (for the auto-refresh badge). */
  export let updatedAt = 0;

  const N = 60;
  const INTERVAL_MS = WAN_SAMPLE_MS;
  const MAX_BACKOFF_MS = 15_000;
  const H = 92;

  let box: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let width = 0;

  let downHist: number[] = Array(N).fill(0);
  let upHist: number[] = Array(N).fill(0);
  let dispDown: number[] = Array(N).fill(0);
  let dispUp: number[] = Array(N).fill(0);

  let prev: { rx: number; tx: number; ts: number } | null = null;
  let sampleTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let failures = 0;
  let destroyed = false;
  let activeDevice = '';

  let drawRaf = 0;
  let tweenRaf = 0;
  // Canvas needs resolved colours: read the theme tokens (app.css always defines them).
  let colors = { down: '', up: '', line: '' };

  function readColors() {
    if (typeof document === 'undefined') return;
    const cs = getComputedStyle(document.documentElement);
    colors = {
      down: cs.getPropertyValue('--rate-down').trim(),
      up: cs.getPropertyValue('--rate-up').trim(),
      line: cs.getPropertyValue('--line').trim()
    };
  }

  function resetHistory() {
    downHist = Array(N).fill(0);
    upHist = Array(N).fill(0);
    dispDown = Array(N).fill(0);
    dispUp = Array(N).fill(0);
    prev = null;
    down = null;
    up = null;
    scheduleDraw();
  }

  function schedule(ms: number) {
    if (destroyed) return;
    clearTimeout(sampleTimer);
    sampleTimer = setTimeout(sample, ms);
  }

  async function sample() {
    if (destroyed) return;
    if (typeof document !== 'undefined' && document.hidden) {
      prev = null; // the gap would otherwise read as one huge spike
      schedule(INTERVAL_MS);
      return;
    }
    if (inFlight || !activeDevice) {
      schedule(INTERVAL_MS);
      return;
    }
    inFlight = true;
    const dev = activeDevice;
    try {
      const t0 = performance.now();
      const c = await getDeviceCounters(dev);
      if (destroyed || dev !== activeDevice) return;
      const ts = (t0 + performance.now()) / 2;
      if (c) {
        if (prev) {
          const dt = (ts - prev.ts) / 1000;
          // Counter reset (reboot/reconnect) or a too-short gap: just re-baseline.
          if (dt >= 0.35 && c.rxBytes >= prev.rx && c.txBytes >= prev.tx) {
            const d = ((c.rxBytes - prev.rx) * 8) / dt / 1e6;
            const u = ((c.txBytes - prev.tx) * 8) / dt / 1e6;
            push(d, u);
          }
        }
        prev = { rx: c.rxBytes, tx: c.txBytes, ts };
        updatedAt = Date.now();
      }
      failures = 0;
    } catch {
      failures++;
      prev = null;
    } finally {
      inFlight = false;
      schedule(failures ? Math.min(MAX_BACKOFF_MS, INTERVAL_MS * 2 ** failures) : INTERVAL_MS);
    }
  }

  function push(d: number, u: number) {
    downHist = [...downHist.slice(1), d];
    upHist = [...upHist.slice(1), u];
    down = d;
    up = u;
    // Shift what is on screen one slot left, then ease towards the new values.
    // dispDown/dispUp always hold N entries, so index N - 1 exists.
    dispDown = [...dispDown.slice(1), dispDown[N - 1]!];
    dispUp = [...dispUp.slice(1), dispUp[N - 1]!];
    tween();
  }

  function tween() {
    if (typeof requestAnimationFrame === 'undefined') {
      dispDown = [...downHist];
      dispUp = [...upHist];
      scheduleDraw();
      return;
    }
    if (tweenRaf) cancelAnimationFrame(tweenRaf);
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      tweenRaf = 0;
      dispDown = [...downHist];
      dispUp = [...upHist];
      scheduleDraw();
      return;
    }
    // Copies: the step below mutates dispDown/dispUp in place.
    const fromD = dispDown.slice();
    const fromU = dispUp.slice();
    const t0 = performance.now();
    const DUR = 420;
    const step = (now: number) => {
      if (destroyed) return;
      const p = Math.min(1, (now - t0) / DUR);
      const e = 1 - Math.pow(1 - p, 3);
      // All four arrays hold N entries and i < N.
      for (let i = 0; i < N; i++) {
        dispDown[i] = fromD[i]! + (downHist[i]! - fromD[i]!) * e;
        dispUp[i] = fromU[i]! + (upHist[i]! - fromU[i]!) * e;
      }
      draw();
      tweenRaf = p < 1 ? requestAnimationFrame(step) : 0;
    };
    tweenRaf = requestAnimationFrame(step);
  }

  function scheduleDraw() {
    if (drawRaf || typeof requestAnimationFrame === 'undefined') return;
    drawRaf = requestAnimationFrame(() => {
      drawRaf = 0;
      draw();
    });
  }

  function draw() {
    if (!canvas || width <= 0) return;
    const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    const W = Math.round(width);
    const pw = Math.max(1, Math.round(W * dpr));
    const ph = Math.round(H * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // dispDown/dispUp always hold N entries (and arr below is one of them), so every index used in this function is in range.
    let rawMax = 0.5;
    for (let i = 0; i < N; i++) rawMax = Math.max(rawMax, dispDown[i]!, dispUp[i]!);
    const maxV = rawMax < 5 ? Math.max(1, Math.ceil(rawMax)) : Math.ceil(rawMax / 5) * 5;
    const padT = 4, padB = 2;
    const gh = H - padT - padB;
    const X = (i: number) => (W * i) / (N - 1);
    const Y = (v: number) => Math.max(padT, Math.min(padT + gh, padT + gh * (1 - v / maxV)));

    // Faint mid gridline for scale.
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, padT + gh / 2);
    ctx.lineTo(W, padT + gh / 2);
    ctx.stroke();

    const trace = (arr: number[]) => {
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
      trace(arr);
      ctx.lineTo(X(N - 1), padT + gh);
      ctx.lineTo(X(0), padT + gh);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, padT, 0, padT + gh);
      g.addColorStop(0, fillTop);
      g.addColorStop(1, fillBottom);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.beginPath();
      trace(arr);
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.75;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(X(N - 1) - 2, Y(arr[N - 1]!), 2.5, 0, 7);
      ctx.fillStyle = stroke;
      ctx.fill();
    };
    // Larger series behind, smaller in front, so neither area hides the other's line.
    let sumD = 0, sumU = 0;
    for (let i = 0; i < N; i++) { sumD += dispDown[i]!; sumU += dispUp[i]!; }
    const dl = () => series(dispDown, colors.down, 'rgba(22,163,74,.36)', 'rgba(22,163,74,.05)');
    const ul = () => series(dispUp, colors.up, 'rgba(37,99,235,.34)', 'rgba(37,99,235,.06)');
    if (sumU > sumD) { ul(); dl(); } else { dl(); ul(); }
  }

  // New WAN device (first load or WAN change): restart the graph cleanly.
  $: if (device !== activeDevice) {
    activeDevice = device;
    resetHistory();
    if (!destroyed && sampleTimer !== undefined) schedule(0);
  }

  $: if ($theme) {
    readColors();
    scheduleDraw();
  }

  $: peak = Math.max(0, ...downHist);
  $: ariaLabel = down != null
    ? `WAN throughput, last 60 seconds: download ${down.toFixed(1)} Mbps, upload ${(up ?? 0).toFixed(1)} Mbps, peak download ${peak.toFixed(1)} Mbps`
    : 'WAN throughput graph, collecting data';

  let ro: ResizeObserver | null = null;
  onMount(() => {
    readColors();
    if (typeof ResizeObserver !== 'undefined' && box) {
      ro = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width ?? 0;
        if (Math.abs(w - width) >= 1) {
          width = w;
          scheduleDraw();
        }
      });
      ro.observe(box);
    }
    width = box?.clientWidth ?? 0;
    scheduleDraw();
    schedule(0);
  });

  onDestroy(() => {
    destroyed = true;
    clearTimeout(sampleTimer);
    ro?.disconnect();
    if (typeof cancelAnimationFrame !== 'undefined') {
      if (drawRaf) cancelAnimationFrame(drawRaf);
      if (tweenRaf) cancelAnimationFrame(tweenRaf);
    }
  });
</script>

<div class="wsg" bind:this={box} role="img" aria-label={ariaLabel}>
  <canvas bind:this={canvas} aria-hidden="true"></canvas>
</div>

<style>
  /* Fixed-height box; the canvas is taken out of flow so its pixel size can never feed back
     into layout (the classic ResizeObserver → resize → observe loop that hangs a tab). */
  .wsg {
    position: relative;
    height: 92px;
    width: 100%;
    margin: 0;
    overflow: hidden;
    contain: strict;
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
  }
</style>
