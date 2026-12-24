<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Per-device parental schedule: days, From / Until window, and the pause notice.
  import { DAY_PILLS, toggleDay, type ParentalDraft } from '../../lib/deviceDrawer';
  import type { ParentalRule } from '../../lib/parental';
  import Icon from '../Icon.svelte';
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
  const off = $derived(busy || !canEdit || !draft.enabled || locked);
</script>

<!-- Parental schedule & pause -->
<div class="panel" style="box-shadow:none">
  <div class="panel-b" style="padding:14px;display:grid;gap:10px">
    <div class="dr-head">
      <span style="display:inline-flex;align-items:center;gap:7px;font-weight:600;font-size:14.5px">
        <Icon name="i-clock" size={16} /> {tr('common.parentalSchedule', 'Parental schedule')}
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
        <label class="hint" for="dr-p-from" style="display:block;margin-bottom:5px">{tr('drawerParental.from', 'From')}</label>
        <input id="dr-p-from" type="time" bind:value={draft.from} style="width:100%" disabled={off} />
      </div>
      <div>
        <label class="hint" for="dr-p-to" style="display:block;margin-bottom:5px">{tr('drawerParental.until', 'Until')}</label>
        <input id="dr-p-to" type="time" bind:value={draft.to} style="width:100%" disabled={off} />
      </div>
    </div>

    <div class="hint" style="line-height:1.45">
      {#if rule?.paused}
        <span style="color:var(--crit-text);font-weight:600">{tr('drawerParental.internetIsCurrentlyPaused', 'Internet is currently paused')}</span> {tr('drawerParental.forThisDevice', 'for this device.{v}', { v: rule?.scheduled
          ? ` Saved schedule (${rule.from}–${rule.to}) stays active when resumed.`
          : '' })}
      {:else}
        {tr('drawerParental.noInternetDuringTheSelected', 'No internet during the selected window (router local time). Pause Internet blocks immediately while preserving your schedule.')}
      {/if}
    </div>

    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:2px">
      <button
        class="btn sm primary"
        style="min-width:auto;padding:0 16px"
        type="button"
        onclick={onSave}
        disabled={busy || !canEdit || !dirty || (locked && draft.enabled)}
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
