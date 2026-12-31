<script lang="ts">
  // One Wi-Fi schedule in the list. A copy of a Gateway schedule (on an access point) is read-only.
  import { tr } from '../../lib/i18n';
  import { formatScheduleDays, isInQuietWindow, type WifiSchedule } from '../../lib/wifiSchedule';
  import Icon from '../Icon.svelte';

  interface Props {
    s: WifiSchedule;
    now: Date;
    readOnly: boolean;
    busy: boolean;
    formOpen: boolean;
    /** No network on this router has the schedule's name (renamed or deleted elsewhere): it does nothing. */
    orphan: boolean;
    /** Left over on an Adopted AP: it can only be removed. */
    removeOnly?: boolean;
    onToggle: (on: boolean) => void;
    onEdit: () => void;
    onRemove: () => void;
  }
  let { s, now, readOnly, busy, formOpen, orphan, removeOnly = false, onToggle, onEdit, onRemove }: Props = $props();
</script>

<div class="ws-row" class:ws-row-paused={!s.enabled}>
  <div class="ws-row-left">
    <span class="ws-ssid-ico"><Icon name="i-wifi" size={16} /></span>
    <div class="ws-row-info">
      <div class="ws-row-title">
        <b>{s.ssid}</b>
        {#if orphan}
          <span class="statechip st-paused">{tr('wifisched.noNetwork', 'No network')}</span>
        {:else}
          <span class="statechip {s.enabled ? 'st-ok' : 'st-paused'}">
            {s.enabled ? tr('wifisched.on', 'Active') : tr('wifisched.off', 'Paused')}
          </span>
        {/if}
        {#if s.origin === 'gateway'}
          <span class="node-badge node-gw">{tr('wifisched.fromGatewayChip', 'From Gateway')}</span>
        {/if}
        {#if !orphan && isInQuietWindow(s, now)}
          <span class="statechip st-sched">{tr('wifisched.offNow', 'Off now')}</span>
        {:else if s.offFrom > s.offTo}
          <span class="statechip st-sched">{tr('wifisched.overnight', 'Overnight')}</span>
        {/if}
      </div>
      <div class="ws-row-sub">
        <span>{tr('wifisched.window', 'Off {from}–{to}', { from: s.offFrom, to: s.offTo })}</span>
        <span aria-hidden="true">·</span>
        <span>{formatScheduleDays(s.days)}</span>
      </div>
      {#if orphan}
        <span class="hint">
          {tr(
            'wifisched.noNetworkWhy',
            'No Wi-Fi network has this name now, so nothing is turned off. Remove this schedule and add one for the new name.'
          )}
        </span>
      {/if}
    </div>
  </div>
  {#if !readOnly && s.origin !== 'gateway'}
    <div class="ws-row-acts">
      {#if !removeOnly}
      <label class="toggle">
        <input
          type="checkbox"
          aria-label={tr('wifisched.toggleAria', 'Enable schedule for {ssid}', { ssid: s.ssid })}
          checked={s.enabled}
          disabled={busy}
          onchange={(e) => onToggle((e.currentTarget as HTMLInputElement).checked)}
        /><span class="track"></span><span class="knob"></span>
      </label>
      <button class="btn sm" type="button" onclick={onEdit} disabled={busy || formOpen}>
        <Icon name="i-edit" size={14} />
        {tr('common.edit', 'Edit')}
      </button>
      {/if}
      <button class="btn sm danger" type="button" onclick={onRemove} disabled={busy}>
        <Icon name="i-trash" size={14} />
        {tr('common.remove', 'Remove')}
      </button>
    </div>
  {/if}
</div>

<style>
  .ws-ssid-ico {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    background: var(--accent-soft);
    color: var(--accent-text);
    border: 1px solid var(--line);
  }
  .ws-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 12px 14px;
    background: var(--bg);
  }
  .ws-row-paused {
    opacity: 0.78;
  }
  .ws-row-left {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }
  .ws-row-info {
    display: grid;
    gap: 3px;
    min-width: 0;
  }
  .ws-row-title {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .ws-row-sub {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .ws-row-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }
</style>
