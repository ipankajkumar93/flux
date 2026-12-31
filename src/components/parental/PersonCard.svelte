<script lang="ts">
  import { tr } from '../../lib/i18n';
  // One person: their devices, pause / resume, and bedtime.
  import { session } from '../../lib/stores';
  import {
    DAYS,
    dayShortLabel,
    toggledDays,
    type BedtimeDraft,
    type DayKey,
    type PauseMode,
    type Person
  } from '../../lib/people';
  import Icon from '../Icon.svelte';
  import TimePick from '../TimePick.svelte';

  interface Props {
    person: Person;
    /** '' while the person is not paused. */
    pauseText: string;
    /** Edited in place; saved with onSaveBedtime. */
    bedtime: BedtimeDraft | undefined;
    deviceLabel: (mac: string) => string;
    busy: boolean;
    /** This AP cannot enforce a pause or bedtime (HW-57): new ones are disabled, ending one is not. */
    pauseLocked: boolean;
    onPause: (mode: PauseMode) => void;
    onResume: () => void;
    onEdit: () => void;
    onRemove: () => void;
    onSaveBedtime: () => void;
  }
  let {
    person,
    pauseText,
    bedtime = $bindable(),
    deviceLabel,
    busy,
    pauseLocked,
    onPause,
    onResume,
    onEdit,
    onRemove,
    onSaveBedtime
  }: Props = $props();

  const readOnly = $derived($session.readOnly);
  const pauseTip = $derived(
    pauseLocked ? tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.') : undefined
  );
  function toggleDay(day: DayKey) {
    if (bedtime) bedtime.days = toggledDays(bedtime.days, day);
  }
</script>

<div class="pp-card">
  <div class="pp-top">
    <div>
      <div class="pp-name">
        <b>{person.name}</b>
        {#if pauseText}
          <span class="statechip st-sched">{pauseText}</span>
        {/if}
      </div>
      <div class="pp-macs">
        {#each person.macs as m (m)}
          <span class="cnt-pill mono">{deviceLabel(m)}</span>
        {/each}
      </div>
    </div>
    {#if !readOnly}
      <div class="pp-acts">
        {#if pauseText}
          <button class="btn sm good" type="button" onclick={onResume} disabled={busy}>
            {tr('people.resume', 'Resume')}
          </button>
        {:else}
          <button
            class="btn sm"
            type="button"
            onclick={() => onPause('1h')}
            disabled={busy || pauseLocked}
            title={pauseTip}
          >
            {tr('people.pause1h', 'Pause 1h')}
          </button>
          <button
            class="btn sm"
            type="button"
            onclick={() => onPause('morning')}
            disabled={busy || pauseLocked}
            title={pauseTip}
          >
            {tr('people.pauseMorning', 'Until 7am')}
          </button>
          <button
            class="btn sm warn"
            type="button"
            onclick={() => onPause('forever')}
            disabled={busy || pauseLocked}
            title={pauseTip}
          >
            {tr('people.pauseForever', 'Pause')}
          </button>
        {/if}
        <button class="btn sm" type="button" onclick={onEdit} disabled={busy}>
          <Icon name="i-edit" size={14} />
          {tr('common.edit', 'Edit')}
        </button>
        <button class="btn sm danger" type="button" onclick={onRemove} disabled={busy}>
          <Icon name="i-trash" size={14} />
          {tr('common.remove', 'Remove')}
        </button>
      </div>
    {/if}
  </div>

  {#if bedtime}
    <div class="pp-bed">
      <label class="pp-check">
        <input
          type="checkbox"
          bind:checked={bedtime.enabled}
          disabled={readOnly || busy || (pauseLocked && !bedtime.enabled)}
        />
        <span>{tr('people.bedtime', 'Bedtime')}</span>
      </label>
      <div class="pp-days">
        {#each DAYS as day (day)}
          <button
            type="button"
            class="btn sm"
            class:primary={bedtime.days.includes(day)}
            aria-pressed={bedtime.days.includes(day)}
            disabled={readOnly || busy || !bedtime.enabled || pauseLocked}
            onclick={() => toggleDay(day)}
          >
            {dayShortLabel(day)}
          </button>
        {/each}
      </div>
      <div class="pp-times">
        <span class="pp-time">
          <span>{tr('people.from', 'From')}</span>
          <TimePick
            bind:value={bedtime.from}
            label={tr('people.bedFrom', 'Bedtime from')}
            disabled={readOnly || busy || !bedtime.enabled || pauseLocked}
          />
        </span>
        <span class="pp-time">
          <span>{tr('people.to', 'To')}</span>
          <TimePick
            bind:value={bedtime.to}
            label={tr('people.bedTo', 'Bedtime until')}
            disabled={readOnly || busy || !bedtime.enabled || pauseLocked}
          />
        </span>
        {#if !readOnly}
          <button
            class="btn sm primary"
            type="button"
            onclick={onSaveBedtime}
            disabled={busy || (pauseLocked && bedtime.enabled)}
            title={pauseLocked && bedtime.enabled ? pauseTip : undefined}
          >
            {tr('common.save', 'Save')}
          </button>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .pp-card {
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 12px 14px;
    display: grid;
    gap: 12px;
  }
  .pp-top {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
  }
  .pp-name {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
  }
  .pp-macs,
  .pp-acts,
  .pp-days,
  .pp-times {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .pp-time {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .pp-time > span:first-child {
    min-width: 34px;
  }
  .pp-bed {
    border-top: 1px solid var(--line);
    padding-top: 10px;
    display: grid;
    gap: 8px;
  }
  .pp-check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 24px;
    cursor: pointer;
    font-size: 13px;
  }
  @media (pointer: coarse) {
    .pp-check {
      min-height: 44px;
    }
  }
</style>
