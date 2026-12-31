<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Per-device parental schedule: days, From / Until window, and the pause notice.
  import { DAY_PILLS, toggleDay, type ParentalDraft } from '../../lib/deviceDrawer';
  import { scheduleProblem, type ParentalRule } from '../../lib/parental';
  import Icon from '../Icon.svelte';
  import TimePick from '../TimePick.svelte';
  import { monitoredDhcpOff } from '../../lib/meshMembership';

  interface Props {
    draft: ParentalDraft;
    rule: ParentalRule | null;
    busy: boolean;
    canEdit: boolean;
    dirty: boolean;
    onSave: () => void;
  }
  let { draft = $bindable(), rule, busy, canEdit, dirty, onSave }: Props = $props();
  // HW-57: on a Monitored AP with DHCP off a schedule can only be turned off (and saved).
  const locked = $derived($monitoredDhcpOff);
  const problem = $derived(draft.enabled ? scheduleProblem(draft.days, draft.from, draft.to) : '');
  const off = $derived(busy || !canEdit || !draft.enabled || locked);
</script>

<!-- Parental schedule & pause -->
<div class="panel u-shadow-none">
  <div class="panel-b u-p-14 u-grid u-gap-10">
    <div class="dr-head">
      <span class="u-inline-flex u-items-center u-gap-7 u-fw-600 u-fs-14-5">
        <Icon name="i-schedule" size={16} /> {tr('common.parentalSchedule', 'Parental schedule')}
      </span>
      <label class="toggle">
        <input aria-label={tr('drawerParental.enableParentalSchedule', 'Enable parental schedule')} type="checkbox" bind:checked={draft.enabled} disabled={busy || !canEdit || (locked && !draft.enabled)} />
        <span class="track"></span><span class="knob"></span>
      </label>
    </div>

    <div class="dr-days" class:dr-disabled={!draft.enabled} role="group" aria-label={tr('drawerParental.parentalScheduleDays', 'Parental schedule days')}>
      {#each DAY_PILLS as d (d.id)}
        <button
          type="button"
          class="dr-day"
          class:on={draft.days.includes(d.id)}
          aria-pressed={draft.days.includes(d.id)}
          disabled={off}
          onclick={() => (draft.days = toggleDay(draft.days, d.id))}
        >
          {d.label}
        </button>
      {/each}
    </div>

    <div class="dr-grid2" class:dr-disabled={!draft.enabled} aria-disabled={!draft.enabled}>
      <div>
        <span class="hint u-block u-mb-5">{tr('drawerParental.from', 'From')}</span>
        <TimePick bind:value={draft.from} label={tr('timePick.blockedFrom', 'Blocked from')} disabled={off} />
      </div>
      <div>
        <span class="hint u-block u-mb-5">{tr('drawerParental.until', 'Until')}</span>
        <TimePick bind:value={draft.to} label={tr('timePick.blockedUntil', 'Blocked until')} disabled={off} />
      </div>
    </div>

    {#if problem}<p class="hint u-c-warn-text u-m-0" role="alert">{problem}</p>{/if}
    <div class="hint u-lh-1-45">
      {#if rule?.paused}
        <span class="u-c-crit-text u-fw-600">{tr('drawerParental.internetIsCurrentlyPaused', 'Internet is currently paused')}</span> {tr('drawerParental.forThisDevice', 'for this device.{v}', { v: rule?.scheduled
          ? ` Saved schedule (${rule.from}–${rule.to}) stays active when resumed.`
          : '' })}
      {:else}
        {tr('drawerParental.noInternetDuringTheSelected', 'No internet during the selected window (router local time). Pause Internet blocks immediately while preserving your schedule.')}
      {/if}
    </div>

    <div class="u-flex u-justify-flex-end u-gap-8 u-mt-2">
      <button
        class="btn sm primary u-min-w-auto u-p-0-16"
        type="button"
        onclick={onSave}
        disabled={busy || !canEdit || !dirty || problem !== '' || (locked && draft.enabled)}
      >
        {tr('common.save', 'Save')}
      </button>
    </div>
  </div>
</div>

<style>
  .dr-days {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .dr-day {
    width: 38px;
    height: 36px;
    border-radius: 10px;
    border: 1.5px solid var(--line);
    background: var(--panel-2);
    color: var(--muted);
    font-size: 12.5px;
    font-weight: 700;
    cursor: pointer;
    transition: 0.14s;
  }
  .dr-day:hover:not(:disabled):not(.on) {
    border-color: var(--accent);
    background: var(--hover-bg);
    color: var(--hover-ink);
  }
  .dr-day.on {
    border-color: var(--accent);
    background: var(--accent-soft);
    color: var(--accent-text);
  }
  .dr-day:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
