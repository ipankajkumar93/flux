<script lang="ts">
  // Per-SSID Wi-Fi quiet-hours schedules (U-TD5B): list + editor. Skips client/mesh backhaul interfaces.
  // Guard (TO_DO 5): scheduling a LAN SSID off needs an explicit confirm, because the admin may be
  // managing the router over it.
  import { onMount } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import {
    deleteWifiSchedule,
    formatScheduleDays,
    isInQuietWindow,
    loadWifiSchedules,
    saveWifiSchedule,
    saveWifiSchedulesForAll,
    scheduleRisk,
    type ScheduleDraft,
    type WifiSchedule
  } from '../../lib/wifiSchedule';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import WifiScheduleEditor from './WifiScheduleEditor.svelte';

  let { networks }: { networks: { ssid: string; network: string }[] } = $props();

  let schedules = $state<WifiSchedule[]>([]);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');
  let formOpen = $state(false);
  let editing = $state<WifiSchedule | null>(null);
  let delTarget = $state<WifiSchedule | null>(null);
  let pending = $state<{ draft: ScheduleDraft; warnings: string[] } | null>(null);
  let now = $state(new Date());

  const readOnly = $derived(Boolean($session.readOnly));
  const uniqueSsids = $derived([...new Set(networks.map((n) => n.ssid).filter(Boolean))].sort());

  async function load() {
    loading = true;
    error = '';
    try {
      schedules = await loadWifiSchedules();
      now = new Date();
    } catch (e) {
      error = errorText(e, tr('wifisched.loadFailed', 'Could not load Wi-Fi schedules.'));
    } finally {
      loading = false;
    }
  }
  onMount(load);

  function openNew() {
    editing = null;
    formOpen = true;
  }
  function openEdit(s: WifiSchedule) {
    editing = s;
    formOpen = true;
  }

  /** Ask before a schedule may turn off a LAN SSID; otherwise save straight away. */
  function requestSave(draft: ScheduleDraft) {
    if (readOnly) return;
    const warnings = draft.enabled ? scheduleRisk(draft.ssids, networks) : [];
    if (warnings.length) pending = { draft, warnings };
    else void save(draft);
  }

  async function save(draft: ScheduleDraft) {
    busy = true;
    try {
      const t = { enabled: draft.enabled, days: draft.days, offFrom: draft.offFrom, offTo: draft.offTo };
      if (draft.ssids.length > 1) {
        const ids = await saveWifiSchedulesForAll(draft.ssids, t);
        toast(
          tr('wifisched.savedAll', 'Saved separate schedules for {count} Wi-Fi networks.', { count: ids.length }),
          'success'
        );
      } else {
        await saveWifiSchedule({ ...(draft.id ? { id: draft.id } : {}), ssid: draft.ssids[0] ?? '', ...t });
        toast(tr('wifisched.saved', 'Wi-Fi schedule saved.'), 'success');
      }
      formOpen = false;
      pending = null;
      await load();
    } catch (e) {
      toast(errorText(e, tr('wifisched.saveFailed', 'Could not save Wi-Fi schedule.')), 'error');
    } finally {
      busy = false;
    }
  }

  function toggleEnabled(s: WifiSchedule, checked: boolean) {
    if (readOnly || busy) return;
    requestSave({ id: s.id, ssids: [s.ssid], enabled: checked, days: s.days, offFrom: s.offFrom, offTo: s.offTo });
  }

  async function confirmDelete() {
    if (!delTarget || readOnly) return;
    busy = true;
    try {
      await deleteWifiSchedule(delTarget.id);
      delTarget = null;
      toast(tr('wifisched.deleted', 'Wi-Fi schedule removed.'), 'success');
      await load();
    } catch (e) {
      toast(errorText(e, tr('wifisched.deleteFailed', 'Could not remove Wi-Fi schedule.')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="panel ws-panel">
  <div class="panel-h">
    <h2>{tr('wifisched.title', 'Wi-Fi Schedule')} <span class="cnt-pill">{schedules.length}</span></h2>
    <div class="ws-head-acts">
      <button class="btn sm" type="button" onclick={load} disabled={loading}>
        <span class="spin-ic" class:spinning={loading}><Icon name="i-refresh" size={14} /></span>{tr(
          'common.refresh',
          'Refresh'
        )}
      </button>
      {#if !readOnly && !formOpen}
        <button
          class="btn sm primary"
          type="button"
          onclick={openNew}
          disabled={busy || loading || !!error || uniqueSsids.length === 0}
        >
          {tr('wifisched.add', 'Add schedule')}
        </button>
      {/if}
    </div>
  </div>

  <div class="panel-b">
    {#if loading && schedules.length === 0}
      <div class="skel ws-skel"></div>
    {:else if error}
      <p class="ws-err" role="alert">
        {error} <button class="link-btn" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>
      </p>
    {:else if schedules.length === 0 && !formOpen}
      <div class="ws-empty">
        <span class="ws-empty-ico"><Icon name="i-wifi" size={18} /></span>
        <div>
          <b>{tr('wifisched.emptyTitle', 'No quiet-hours schedules yet')}</b>
          <p class="hint">
            {tr(
              'wifisched.empty',
              'Automatically turn Wi-Fi networks off during quiet hours (supports overnight schedules). Mesh backhaul and client links are never turned off.'
            )}
          </p>
        </div>
      </div>
    {:else if schedules.length > 0}
      <div class="ws-list">
        {#each schedules as s (s.id)}
          <div class="ws-row" class:ws-row-paused={!s.enabled}>
            <div class="ws-row-left">
              <span class="ws-ssid-ico"><Icon name="i-wifi" size={16} /></span>
              <div class="ws-row-info">
                <div class="ws-row-title">
                  <b>{s.ssid}</b>
                  <span class="statechip {s.enabled ? 'st-ok' : 'st-paused'}">
                    {s.enabled ? tr('wifisched.on', 'Active') : tr('wifisched.off', 'Paused')}
                  </span>
                  {#if isInQuietWindow(s, now)}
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
              </div>
            </div>
            {#if !readOnly}
              <div class="ws-row-acts">
                <label class="toggle">
                  <input
                    type="checkbox"
                    aria-label={tr('wifisched.toggleAria', 'Enable schedule for {ssid}', { ssid: s.ssid })}
                    checked={s.enabled}
                    disabled={busy}
                    onchange={(e) => toggleEnabled(s, (e.currentTarget as HTMLInputElement).checked)}
                  /><span class="track"></span><span class="knob"></span>
                </label>
                <button class="btn sm" type="button" onclick={() => openEdit(s)} disabled={busy || formOpen}>
                  {tr('common.edit', 'Edit')}
                </button>
                <button class="btn sm danger" type="button" onclick={() => (delTarget = s)} disabled={busy}>
                  {tr('common.remove', 'Remove')}
                </button>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/if}

    {#if formOpen && !readOnly}
      {#key editing?.id ?? '+new'}
        <WifiScheduleEditor
          ssids={uniqueSsids}
          {editing}
          {busy}
          showSep={schedules.length > 0}
          onSave={requestSave}
          onCancel={() => (formOpen = false)}
        />
      {/key}
    {/if}
  </div>
</div>

<Modal
  open={pending !== null}
  title={tr('wifisched.riskTitle', 'You may lose access to this router')}
  message={`${(pending?.warnings ?? []).join(' ')} ${tr(
    'wifisched.riskBody',
    'If you manage the router over this Wi-Fi, you will not reach it during quiet hours. Keep a wired connection or another Wi-Fi network for that time.'
  )}`}
  confirmLabel={tr('wifisched.riskConfirm', 'Save schedule')}
  cancelLabel={tr('common.cancel', 'Cancel')}
  {busy}
  onConfirm={() => (pending ? save(pending.draft) : undefined)}
  onCancel={() => {
    pending = null;
    void load();
  }}
/>

<Modal
  open={delTarget !== null}
  danger={true}
  title={tr('wifisched.removeTitle', 'Remove Wi-Fi schedule?')}
  message={tr(
    'wifisched.removeMsg',
    'Stops automatically turning “{ssid}” off during quiet hours. If it is off right now, it comes back on within a minute.',
    {
      ssid: delTarget?.ssid ?? ''
    }
  )}
  confirmLabel={tr('common.remove', 'Remove')}
  cancelLabel={tr('common.cancel', 'Cancel')}
  {busy}
  onConfirm={confirmDelete}
  onCancel={() => (delTarget = null)}
/>

<style>
  /* Same centred column as the LuCI map below it. */
  .ws-panel {
    max-width: 900px;
    width: 100%;
    margin-inline: auto;
  }
  .ws-head-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }
  .ws-err {
    color: var(--crit-text);
    margin: 0;
    font-size: 13px;
  }
  .ws-empty {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 8px 2px;
  }
  .ws-empty-ico,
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
  .ws-empty b {
    display: block;
    margin-bottom: 3px;
  }
  .ws-empty p {
    margin: 0;
  }
  .ws-list {
    display: grid;
    gap: 10px;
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
  .ws-skel {
    height: 120px;
  }
</style>
