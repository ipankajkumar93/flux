<script lang="ts" module>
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
  import { drawWanGraph } from '../lib/wanSpeedGraphDraw';
  import { backoffMs, ratesBetween, wanGraphAria, type CounterSample } from '../lib/wanSpeedGraphView';

  interface Props {
    /** Kernel device carrying the WAN (e.g. eth1, pppoe-wan). */
    device?: string;
    /** Latest rates for the card's numbers (bound by the parent). */
    down?: number | null;
    up?: number | null;
    /** Epoch ms of the last successful sample (for the auto-refresh badge). */
    updatedAt?: number;
  }
  let { device = '', down = $bindable(null), up = $bindable(null), updatedAt = $bindable(0) }: Props = $props();

  const N = 60;
  const INTERVAL_MS = WAN_SAMPLE_MS;
  const MAX_BACKOFF_MS = 15_000;
  const H = 92;

  let box = $state<HTMLDivElement>();
  let canvas = $state<HTMLCanvasElement>();
  let width = 0;

  let downHist = $state.raw<number[]>(Array(N).fill(0));
  let upHist: number[] = Array(N).fill(0);
  let dispDown: number[] = Array(N).fill(0);
  let dispUp: number[] = Array(N).fill(0);

  let prev: CounterSample | null = null;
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
        // Counter reset (reboot/reconnect) or a too-short gap: just re-baseline.
        const rate = prev ? ratesBetween(prev, c, ts) : null;
        if (rate) push(rate.down, rate.up);
        prev = { rx: c.rxBytes, tx: c.txBytes, ts };
        updatedAt = Date.now();
      }
      failures = 0;
    } catch {
      failures++;
      prev = null;
    } finally {
      inFlight = false;
      schedule(backoffMs(failures, INTERVAL_MS, MAX_BACKOFF_MS));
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
    drawWanGraph(ctx, W, H, dispDown, dispUp, colors);
  }

  // New WAN device (first load or WAN change): restart the graph cleanly. Declared before onMount
  // so the first device is set before the first sample.
  $effect(() => {
    if (device !== activeDevice) {
      activeDevice = device;
      resetHistory();
      if (!destroyed && sampleTimer !== undefined) schedule(0);
    }
  });

  $effect(() => {
    if ($theme) {
      readColors();
      scheduleDraw();
    }
  });

  const peak = $derived(Math.max(0, ...downHist));
  const ariaLabel = $derived(wanGraphAria(down, up, peak));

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
