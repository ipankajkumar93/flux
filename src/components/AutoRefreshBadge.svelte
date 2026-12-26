<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { formatCountdown, refreshCountdownLabel } from '../lib/countdown';

  interface Props {
    /** Fallback label when no interval is known (e.g. "Code rotates · 12s" passes its own text). */
    intervalLabel?: string;
    /** Refresh period; with `updatedAt` the badge counts down from this to 0. */
    intervalMs?: number;
    active?: boolean;
    refreshing?: boolean;
    prefix?: string;
    /** When the data was last refreshed (ms epoch); the countdown restarts from here. */
    updatedAt?: number;
  }

  let {
    intervalLabel = '',
    intervalMs = 0,
    active = true,
    refreshing = false,
    prefix = 'Auto',
    updatedAt = 0
  }: Props = $props();

  let now = $state(Date.now());
  let tick: ReturnType<typeof setInterval> | undefined;
  onMount(() => { tick = setInterval(() => { now = Date.now(); }, 1000); });
  onDestroy(() => { if (tick) clearInterval(tick); });

  let counting = $derived(active && intervalMs > 0 && updatedAt > 0);
  let left = $derived(counting ? refreshCountdownLabel(updatedAt, intervalMs, now) : '');
  let label = $derived(!active ? 'Off' : refreshing && counting ? 'now' : left || intervalLabel || formatCountdown(intervalMs));
  let every = $derived(intervalLabel || formatCountdown(intervalMs));
  let formattedTime = $derived(updatedAt
    ? new Date(updatedAt).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '');
  let tip = $derived(active
    ? `${prefix}-refreshes every ${every}${formattedTime ? ` · Last updated ${formattedTime}` : ''}`
    : 'Auto-refresh is paused');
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
