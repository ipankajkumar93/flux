<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { formatCountdown, refreshCountdownLabel } from '../lib/countdown';

  /** Fallback label when no interval is known (e.g. "Code rotates · 12s" passes its own text). */
  export let intervalLabel = '';
  /** Refresh period; with `updatedAt` the badge counts down from this to 0. */
  export let intervalMs = 0;
  export let active = true;
  export let refreshing = false;
  export let prefix = 'Auto';
  /** When the data was last refreshed (ms epoch); the countdown restarts from here. */
  export let updatedAt = 0;

  let now = Date.now();
  let tick: ReturnType<typeof setInterval> | undefined;
  onMount(() => { tick = setInterval(() => { now = Date.now(); }, 1000); });
  onDestroy(() => { if (tick) clearInterval(tick); });

  $: counting = active && intervalMs > 0 && updatedAt > 0;
  $: left = counting ? refreshCountdownLabel(updatedAt, intervalMs, now) : '';
  $: label = !active ? 'Off' : refreshing && counting ? 'now' : left || intervalLabel || formatCountdown(intervalMs);
  $: every = intervalLabel || formatCountdown(intervalMs);
  $: formattedTime = updatedAt
    ? new Date(updatedAt).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
  $: tip = active
    ? `${prefix}-refreshes every ${every}${formattedTime ? ` · Last updated ${formattedTime}` : ''}`
    : 'Auto-refresh is paused';
</script>

<span
  class="ar-pill"
  class:active
  class:paused={!active}
  class:syncing={refreshing}
  title={tip}
  aria-label={tip}
>
  <i class="ar-dot" aria-hidden="true"></i>
  <span aria-hidden="true" class="ar-label">{prefix} · {label}</span>
</span>

<style>
  /* Fixed-width digits so the pill does not jitter while counting down. */
  .ar-label { font-variant-numeric: tabular-nums; }
</style>
