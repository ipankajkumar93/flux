<script lang="ts">
  // When a task runs, chosen from lists only. The parent gets the choice; lib/cronPick turns it into a cron schedule.
  import {
    EVERY_MINUTES,
    HOURS,
    MINUTES,
    cronOf,
    daysFor,
    describePick,
    monthNames,
    rareDay,
    repeatChoices,
    two,
    weekdayChoices,
    type SchedulePick
  } from '../lib/cronPick';
  import { tr } from '../lib/i18n';
  import Icon from './Icon.svelte';

  interface Props {
    pick: SchedulePick;
    /** Why this cannot be saved, or ''. */
    problem?: string;
    disabled?: boolean;
  }
  let { pick = $bindable(), problem = '', disabled = false }: Props = $props();

  const days = $derived(daysFor(pick));
  /** A shorter month was chosen: its last day instead of one it does not have. */
  function keepDay() {
    const last = daysFor(pick).length;
    if (pick.day > last) pick.day = last;
  }
</script>

<div class="pick">
  <span class="part">
    <span class="hint">{tr('schedulePicker.repeat', 'repeat')}</span>
    <select
      aria-label={tr('schedulePicker.howOften', 'How often')}
      bind:value={pick.repeat}
      onchange={keepDay}
      {disabled}
    >
      {#each repeatChoices() as r (r.value)}<option value={r.value}>{r.label}</option>{/each}
    </select>
  </span>

  {#if pick.repeat === 'minutes'}
    <span class="part">
      <span class="hint">{tr('schedulePicker.every', 'every')}</span>
      <span class="lists">
        <select
          aria-label={tr('schedulePicker.minutesBetween', 'Minutes between runs')}
          bind:value={pick.every}
          {disabled}
        >
          {#each EVERY_MINUTES as n (n)}<option value={n}>{n}</option>{/each}
        </select>
        <span class="hint">{tr('schedulePicker.min', 'min')}</span>
      </span>
    </span>
  {:else}
    {#if pick.repeat === 'week'}
      <span class="part">
        <span class="hint">{tr('schedulePicker.on', 'on')}</span>
        <span class="lists">
          <select aria-label={tr('schedulePicker.weekday', 'Day of the week')} bind:value={pick.weekday} {disabled}>
            {#each weekdayChoices() as d (d.value)}<option value={d.value}>{d.label}</option>{/each}
          </select>
        </span>
      </span>
    {/if}
    {#if pick.repeat === 'month' || pick.repeat === 'year'}
      <span class="part">
        <span class="hint">{tr('schedulePicker.onDay', 'on day')}</span>
        <span class="lists">
          <select aria-label={tr('schedulePicker.day', 'Day of the month')} bind:value={pick.day} {disabled}>
            {#each days as d (d)}<option value={d}>{d}</option>{/each}
          </select>
          {#if pick.repeat === 'year'}
            <select
              aria-label={tr('schedulePicker.month', 'Month')}
              bind:value={pick.month}
              onchange={keepDay}
              {disabled}
            >
              {#each monthNames() as m, i (m)}<option value={i + 1}>{m}</option>{/each}
            </select>
          {/if}
        </span>
      </span>
    {/if}
    <span class="part">
      <span class="hint">
        {pick.repeat === 'hour' ? tr('schedulePicker.atMinute', 'at minute') : tr('schedulePicker.at', 'at')}
      </span>
      <span class="lists">
        {#if pick.repeat !== 'hour'}
          <select aria-label={tr('schedulePicker.hour', 'Hour')} bind:value={pick.hour} {disabled}>
            {#each HOURS as h (h)}<option value={h}>{two(h)}</option>{/each}
          </select>
          <b aria-hidden="true">:</b>
        {/if}
        <select aria-label={tr('schedulePicker.minute', 'Minute')} bind:value={pick.minute} {disabled}>
          {#each MINUTES as m (m)}<option value={m}>{two(m)}</option>{/each}
        </select>
      </span>
    </span>
  {/if}
</div>

{#if problem}
  <p id="cron-bad" class="hint u-m-0 u-mt-16 u-c-crit-text" role="alert">{problem}</p>
{:else}
  <div class="sum">
    <Icon name="i-schedule" size={18} />
    <span class="say">
      <b>{describePick(pick)}</b>
      {#if rareDay(pick)}<small>{rareDay(pick)}</small>{/if}
    </span>
    <code title={tr('schedulePicker.asSaved', 'How the router stores it')} data-cron>{cronOf(pick)}</code>
  </div>
{/if}

<style>
  /* The words are a column of their own, so all first lists start at one line (user 2026-12-30). */
  .pick {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr);
    gap: 8px;
  }
  .part {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    align-items: center;
  }
  .lists {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .pick select {
    width: auto;
    min-width: 0;
    justify-self: start;
  }
  .sum {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    margin-top: 16px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    background: var(--panel-2);
    color: var(--accent-text);
  }
  .say {
    flex: 1 1 160px;
    color: var(--ink);
    font-size: 13.5px;
  }
  .say small {
    display: block;
    margin-top: 2px;
    color: var(--muted);
  }
  .sum code {
    padding: 3px 8px;
    border-radius: 7px;
    background: var(--accent-soft);
    font-family: ui-monospace, monospace;
    font-size: 12px;
    white-space: nowrap;
  }
</style>
