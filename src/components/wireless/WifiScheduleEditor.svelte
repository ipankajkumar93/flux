<script lang="ts">
  // Editor for a Wi-Fi quiet-hours schedule (U-TD5B). A new one can cover several SSIDs (one section
  // each); the network picker and the "Schedule all SSIDs" toggle stay in step both ways.
  import { untrack } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { DAYS, dayShortLabel, type DayKey } from '../../lib/people';
  import {
    WEEKDAYS,
    WEEKENDS,
    coversAll,
    formatScheduleDays,
    selectAllSsids,
    validateWifiSchedule,
    type ScheduleDraft,
    type WifiSchedule
  } from '../../lib/wifiSchedule';
  import WifiSsidPicker from './WifiSsidPicker.svelte';
  import TimePick from '../TimePick.svelte';

  interface Props {
    ssids: string[];
    /** Schedule being edited, or null for a new one. */
    editing: WifiSchedule | null;
    busy: boolean;
    showSep: boolean;
    /** Adopted access points that can follow this schedule (0 hides the option). */
    adoptedAps?: number;
    /** Editing an access point's own schedules (Monitored AP) instead of this router's. */
    onAp?: boolean;
    onSave: (d: ScheduleDraft) => void;
    onCancel: () => void;
  }
  let { ssids, editing, busy, showSep, adoptedAps = 0, onAp = false, onSave, onCancel }: Props = $props();

  // The form starts from the props once (the panel re-creates it per schedule with {#key}).
  // A new schedule starts with one SSID (never "all"): scheduling every network off is an explicit choice.
  const init = untrack(() => ({ editing, first: ssids.slice(0, 1) }));
  let selected = $state<string[]>(init.editing ? [init.editing.ssid] : init.first);
  let enabled = $state(init.editing?.enabled ?? true);
  let days = $state<DayKey[]>(init.editing ? [...init.editing.days] : [...DAYS]);
  let offFrom = $state(init.editing?.offFrom ?? '23:00');
  let offTo = $state(init.editing?.offTo ?? '06:30');
  let mirror = $state(init.editing?.mirror ?? true);

  const isNew = $derived(!editing);
  const applyAll = $derived(coversAll(selected, ssids));
  const isOvernight = $derived(offFrom > offTo);
  const pickerLabel = $derived(
    applyAll
      ? tr('wifisched.pickAll', 'All {count} networks', { count: ssids.length })
      : selected.length === 1
        ? (selected[0] ?? '')
        : tr('wifisched.pickSome', '{count} networks', { count: selected.length })
  );
  const validationError = $derived(
    selected.length === 0
      ? tr('wifisched.ssidRequired', 'Choose a Wi-Fi network (SSID).')
      : (selected.map((x) => validateWifiSchedule({ ssid: x, enabled, days, offFrom, offTo })).find(Boolean) ?? null)
  );

  const sameDays = (a: DayKey[], b: readonly DayKey[]) => a.length === b.length && b.every((d) => a.includes(d));
  function toggleDay(day: DayKey) {
    days = days.includes(day) ? days.filter((d) => d !== day) : DAYS.filter((d) => d === day || days.includes(d));
  }
  function submit() {
    if (validationError) return;
    onSave({ id: editing?.id ?? '', ssids: [...selected], enabled, days, offFrom, offTo, mirror });
  }
</script>

<div class="ws-editor" class:ws-sep={showSep}>
  <div class="ws-editor-h">
    <b>
      {editing
        ? tr('wifisched.editTitle', 'Edit schedule — {ssid}', { ssid: editing.ssid })
        : tr('wifisched.newTitle', 'New quiet-hours schedule')}
    </b>
    <span class="hint">
      {isOvernight ? tr('wifisched.overnightHint', 'Overnight window') : tr('wifisched.sameDayHint', 'Same-day window')}
      · {formatScheduleDays(days)} · {offFrom} → {offTo}
    </span>
  </div>

  {#if isNew && ssids.length > 1}
    <div class="form-row">
      <div class="lbl">
        {tr('wifisched.applyAll', 'Schedule all SSIDs')}
        <small>
          {tr('wifisched.applyAllHint', 'Creates a separate rule per Wi-Fi network so you can edit each one later')}
        </small>
      </div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            aria-label={tr('wifisched.applyAll', 'Schedule all SSIDs')}
            checked={applyAll}
            onchange={(e) =>
              (selected = selectAllSsids((e.currentTarget as HTMLInputElement).checked, ssids, selected))}
          /><span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
  {/if}

  <div class="form-row">
    <div class="lbl" id="ws-ssid-lbl">{tr('wifisched.ssids', 'Wi-Fi networks (SSID)')}</div>
    <div class="ctl">
      {#if isNew}
        <WifiSsidPicker {ssids} {pickerLabel} labelledby="ws-ssid-lbl" bind:selected />
      {:else}
        <span class="ws-ssid-chip">{editing?.ssid}</span>
      {/if}
    </div>
  </div>

  <div class="form-row">
    <div class="lbl">{tr('wifisched.enabled', 'Schedule active')}</div>
    <div class="ctl">
      <label class="toggle">
        <input type="checkbox" aria-label={tr('wifisched.enabled', 'Schedule active')} bind:checked={enabled} /><span
          class="track"
        ></span><span class="knob"></span>
      </label>
    </div>
  </div>

  <div class="form-row">
    <div class="lbl">
      {tr('wifisched.days', 'Repeat on')}
      <small>{tr('wifisched.daysHint', 'Pick days when quiet hours start')}</small>
    </div>
    <div class="ctl ws-day-wrap">
      <div class="days">
        {#each DAYS as day (day)}
          <button
            type="button"
            class="day"
            class:on={days.includes(day)}
            aria-pressed={days.includes(day)}
            onclick={() => toggleDay(day)}
          >
            {dayShortLabel(day)}
          </button>
        {/each}
      </div>
      <div class="ws-presets">
        <button type="button" class="ws-preset" class:active={sameDays(days, DAYS)} onclick={() => (days = [...DAYS])}>
          {tr('wifisched.everyDay', 'Every day')}
        </button>
        <button
          type="button"
          class="ws-preset"
          class:active={sameDays(days, WEEKDAYS)}
          onclick={() => (days = [...WEEKDAYS])}
        >
          {tr('wifisched.weekdays', 'Weekdays')}
        </button>
        <button
          type="button"
          class="ws-preset"
          class:active={sameDays(days, WEEKENDS)}
          onclick={() => (days = [...WEEKENDS])}
        >
          {tr('wifisched.weekends', 'Weekends')}
        </button>
      </div>
    </div>
  </div>

  <div class="form-row" class:ws-row-last={adoptedAps === 0}>
    <div class="lbl">{tr('wifisched.quietHours', 'Quiet hours')}</div>
    <div class="ctl">
      <TimePick label={tr('wifisched.offFrom', 'Off at')} bind:value={offFrom} />
      <span class="time-to">
        <span class="hint">{tr('common.to', 'to')}</span>
        <TimePick label={tr('wifisched.offTo', 'Back on at')} bind:value={offTo} />
      </span>
      {#if isOvernight}<span class="statechip st-sched">{tr('wifisched.overnight', 'Overnight')}</span>{/if}
    </div>
  </div>

  {#if adoptedAps > 0}
    <div class="form-row ws-row-last">
      <div class="lbl">
        {tr('wifisched.mirror', 'Also on adopted access points')}
        <small>
          {tr(
            'wifisched.mirrorHint',
            'Adopted access points that broadcast the same network turn it off at the same times'
          )}
        </small>
      </div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            aria-label={tr('wifisched.mirror', 'Also on adopted access points')}
            bind:checked={mirror}
          /><span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
  {/if}

  {#if validationError}
    <p class="ws-err" role="alert">{validationError}</p>
  {/if}

  <div class="ws-editor-foot">
    <span class="hint">
      {onAp
        ? tr(
            'wifisched.safetyNoteAp',
            'Runs on this access point by its own clock and time zone. Client links and mesh backhaul are never affected.'
          )
        : adoptedAps > 0
          ? tr(
              'wifisched.safetyNoteMesh',
              "Uses each router's own clock and time zone. Client links and mesh backhaul are never affected."
            )
          : tr(
              'wifisched.safetyNote',
              "Uses this router's clock and time zone. Client links and mesh backhaul are never affected."
            )}
    </span>
    <div class="ws-acts">
      <button class="btn sm" type="button" onclick={onCancel} disabled={busy}>{tr('common.cancel', 'Cancel')}</button>
      <button class="btn sm primary" type="button" onclick={submit} disabled={busy || Boolean(validationError)}>
        {isNew && selected.length > 1
          ? tr('wifisched.saveAllBtn', 'Create {count} schedules', { count: selected.length })
          : tr('common.save', 'Save')}
      </button>
    </div>
  </div>
</div>

<style>
  .ws-editor {
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 14px 16px;
    background: var(--bg);
  }
  .ws-editor.ws-sep {
    margin-top: 14px;
  }
  .ws-editor-h {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: baseline;
    gap: 6px 12px;
    padding-bottom: 10px;
    margin-bottom: 4px;
    border-bottom: 1px solid var(--line);
  }
  .ws-row-last {
    border-bottom: 0;
  }
  .ws-err {
    color: var(--crit-text);
    margin: 0;
    padding-top: 4px;
    font-size: 13px;
  }
  .ws-ssid-chip {
    display: inline-flex;
    align-items: center;
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 500;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--ink);
  }
  .ws-day-wrap {
    display: inline-grid;
    justify-self: start;
    gap: 18px;
    max-width: 100%;
  }
  .ws-presets {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 6px;
  }
  .ws-preset {
    height: 26px;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    cursor: pointer;
  }
  .ws-preset:hover,
  .ws-preset.active {
    border-color: var(--accent);
    color: var(--accent-text);
    background: var(--accent-soft);
  }
  .ws-editor-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }
  .ws-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-left: auto;
  }
  @media (pointer: coarse) {
    .ws-preset {
      min-height: 44px;
    }
  }
</style>
