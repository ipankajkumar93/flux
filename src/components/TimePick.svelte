<script lang="ts">
  // A time of day, chosen from two lists: nothing can be typed (user decision 2026-12-30). The one time field of Flux.
  import { HOURS, MINUTES, two } from '../lib/cronPick';
  import { tr } from '../lib/i18n';

  interface Props {
    /** "HH:MM", or '' for none. */
    value: string;
    /** What the time is for: read out with both lists. */
    label: string;
    /** "No time" can be chosen. */
    optional?: boolean;
    disabled?: boolean | undefined;
  }
  let { value = $bindable(), label, optional = false, disabled = false }: Props = $props();

  const parts = $derived(/^\d\d:\d\d$/.test(value) ? value.split(':') : ['', '']);
  const hour = $derived(parts[0] ?? '');
  const minute = $derived(parts[1] ?? '');
</script>

<span class="tp" role="group" aria-label={label} data-time={value}>
  <select
    aria-label={tr('timePick.hour', '{label}: hour', { label })}
    value={hour}
    onchange={(e) => (value = e.currentTarget.value && `${e.currentTarget.value}:${minute || '00'}`)}
    {disabled}
  >
    {#if optional}<option value="">--</option>{/if}
    {#each HOURS as h (h)}<option value={two(h)}>{two(h)}</option>{/each}
  </select>
  <b aria-hidden="true">:</b>
  <select
    aria-label={tr('timePick.minute', '{label}: minute', { label })}
    value={minute}
    onchange={(e) => (value = e.currentTarget.value && `${hour || '00'}:${e.currentTarget.value}`)}
    disabled={disabled || (optional && !hour)}
  >
    {#if optional && !hour}<option value="">--</option>{/if}
    {#each MINUTES as m (m)}<option value={two(m)}>{two(m)}</option>{/each}
  </select>
</span>

<style>
  .tp {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .tp select {
    width: auto;
    min-width: 0;
  }
</style>
