<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Parental schedule for the selected device: blocked days and hours (overnight windows allowed).
  import type { ParentalDraft } from '../../lib/deviceDrawer';
  import { toggleDay } from '../../lib/deviceDrawer';
  import { WEEKDAYS, scheduleProblem } from '../../lib/parental';
  import { session } from '../../lib/stores';
  import Help from '../Help.svelte';
  import TimePick from '../TimePick.svelte';
  import { monitoredDhcpOff } from '../../lib/meshMembership';
  import Icon from '../Icon.svelte';

  interface Props {
    draft: ParentalDraft;
    hasRule: boolean;
    busy: boolean;
    canEdit: boolean;
    dirty: boolean;
    onSave: () => void;
    onRemoveAll: () => void;
  }
  let { draft = $bindable(), hasRule, busy, canEdit, dirty, onSave, onRemoveAll }: Props = $props();
  // HW-57: on a Monitored AP with DHCP off a schedule can only be turned off (and saved) or removed.
  const locked = $derived($monitoredDhcpOff);
  const problem = $derived(draft.enabled ? scheduleProblem(draft.days, draft.from, draft.to) : '');
  const off = $derived(!canEdit || busy || !draft.enabled || locked);
</script>

<div class="pc-bw-head u-mt-12">
  <div>
    <b>{tr('common.parentalSchedule', 'Parental schedule')}</b>
    <div class="hint u-mt-2">{tr('parentalSchedule.blockInternetAutomaticallyDuringBedtime', 'Block internet automatically during bedtime or study hours.')}</div>
  </div>
  <label class="toggle">
    <input aria-label={tr('parentalSchedule.enableParentalSchedule', 'Enable parental schedule')} type="checkbox" bind:checked={draft.enabled} disabled={!canEdit || busy || (locked && !draft.enabled)} />
    <span class="track"></span><span class="knob"></span>
  </label>
</div>

<div>
  <div class="form-row">
    <div class="lbl">{tr('parentalSchedule.blockedDays', 'Blocked days')}<Help text={tr('parentalSchedule.daysTheBlockApplies', 'Days the block applies.')} /></div>
    <div class="ctl" class:pc-disabled={!draft.enabled} aria-disabled={!draft.enabled}>
      <div class="days">
        {#each WEEKDAYS as d (d)}<button
            type="button"
            class="day"
            class:on={draft.days.includes(d)}
            aria-pressed={draft.days.includes(d)}
            onclick={() => (draft.days = toggleDay(draft.days, d))}
            disabled={off}
          >
            {d}
          </button>{/each}
      </div>
    </div>
  </div>
  <div class="form-row">
    <div class="lbl">
      {tr('parentalSchedule.blockedHours', 'Blocked hours')}<Help
        text={tr('parentalSchedule.supportsSameDayEG', 'Supports same-day (e.g. 14:00 to 16:00) AND overnight bedtime windows (e.g. 21:00 to 07:00).')}
      />
    </div>
    <div class="ctl" class:pc-disabled={!draft.enabled} aria-disabled={!draft.enabled}>
      <TimePick bind:value={draft.from} label={tr('timePick.blockedFrom', 'Blocked from')} disabled={off} />
      <span class="time-to">
        <span class="hint">{tr('common.to', 'to')}</span>
        <TimePick bind:value={draft.to} label={tr('timePick.blockedUntil', 'Blocked until')} disabled={off} />
      </span>
      {#if draft.from > draft.to}<span class="statechip st-sched">{tr('parentalSchedule.overnight', 'Overnight')}</span>{/if}
    </div>
  </div>
</div>
{#if problem}<p class="hint u-c-warn-text u-m-4-0-0" role="alert">{problem}</p>{/if}
{#if !$session.readOnly}
  <div class="form-actions">
    {#if hasRule}<button class="btn" onclick={onRemoveAll} disabled={busy || !canEdit}><Icon name="i-trash" size={14} /> {tr('parentalSchedule.removeAllLimits', 'Remove all limits')}</button>{/if}
    <button
      class="btn primary"
      onclick={onSave}
      disabled={busy || !canEdit || !dirty || problem !== '' || (locked && draft.enabled)}
    >
      {tr('parentalSchedule.saveSchedule', 'Save schedule')}
    </button>
  </div>
{/if}
