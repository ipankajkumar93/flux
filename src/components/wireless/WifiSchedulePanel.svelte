<script lang="ts">
  import { mayReceive } from '../../lib/beaconSession';
  // Per-SSID Wi-Fi quiet-hours schedules (U-TD5B): list + editor. Skips client/mesh backhaul interfaces.
  // Guard (TO_DO 5): scheduling a LAN SSID off needs an explicit confirm, because the admin may be
  // managing the router over it. `client` picks the router (this one, or a Monitored AP); on the
  // Gateway, schedules are then copied to Adopted APs (U-SCHED-AP).
  import { onMount } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { defaultUbusClient, type UbusClient } from '../../lib/ubus';
  import {
    deleteWifiSchedule,
    loadWifiSchedules,
    routerWallClock,
    saveWifiSchedule,
    saveWifiSchedulesForAll,
    scheduleRisk,
    type ScheduleDraft,
    type WifiSchedule
  } from '../../lib/wifiSchedule';
  import { readRouterClock } from '../../lib/people';
  import { mirrorToAdoptedAps, type MeshTarget, type MirrorOutcome } from '../../lib/wifiScheduleMesh';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import WifiScheduleEditor from './WifiScheduleEditor.svelte';
  import WifiScheduleRow from './WifiScheduleRow.svelte';
  import WifiScheduleApStatus from './WifiScheduleApStatus.svelte';
  import Loading from '../Loading.svelte';

  interface Props {
    networks: { ssid: string; network: string }[];
    client?: UbusClient;
    /** Editing a Monitored AP's own schedules. */
    onAp?: boolean;
    /** Adopted APs of this Gateway (get copies of its schedules). */
    adopted?: MeshTarget[];
    /** On an Adopted AP: only its own older schedules, to remove them. The Gateway sets the rest. */
    leftovers?: boolean;
  }
  let { networks, client = defaultUbusClient, onAp = false, adopted = [], leftovers = false }: Props = $props();

  let schedules = $state<WifiSchedule[]>([]);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');
  let formOpen = $state(false);
  let editing = $state<WifiSchedule | null>(null);
  let delTarget = $state<WifiSchedule | null>(null);
  let pending = $state<{ draft: ScheduleDraft; warnings: string[] } | null>(null);
  let now = $state(new Date());
  let apRows = $state<MirrorOutcome[]>([]);
  let apChecking = $state(false);

  const readOnly = $derived(Boolean($session.readOnly));
  const uniqueSsids = $derived([...new Set(networks.map((n) => n.ssid).filter(Boolean))].sort());
  const mirrors = $derived(!onAp && adopted.length > 0);

  async function load() {
    loading = true;
    error = '';
    try {
      const [list, clock] = await Promise.all([loadWifiSchedules(client), readRouterClock(client)]);
      schedules = leftovers ? list.filter((s) => s.origin !== 'gateway') : list;
      // "Off now" is judged on the router's own clock and zone (the runner uses it), not the browser's.
      now = routerWallClock(clock);
    } catch (e) {
      error = errorText(e, tr('wifisched.loadFailed', 'Could not load Wi-Fi schedules.'));
    } finally {
      loading = false;
    }
    if (mirrors && !error) void syncAps(true);
  }
  onMount(load);

  /** Checks (dryRun) or updates the Adopted APs' copies; failures are listed per AP, never hidden. */
  async function syncAps(dryRun: boolean): Promise<void> {
    apChecking = true;
    try {
      // Someone may have signed in since the page read the list.
      const now = adopted.map((t) => ({ ...t, signedIn: mayReceive(t.ip) }));
      apRows = await mirrorToAdoptedAps(now, { dryRun, gwClient: client });
      if (!dryRun && apRows.some((r) => !r.ok)) {
        toast(tr('wifisched.apsSomeFailed', 'Saved here, but some access points were not updated.'), 'warning');
      }
    } catch (e) {
      toast(errorText(e, tr('wifisched.apFailed', 'Could not update this access point.')), 'error');
    } finally {
      apChecking = false;
    }
  }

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
      const t = {
        enabled: draft.enabled,
        days: draft.days,
        offFrom: draft.offFrom,
        offTo: draft.offTo,
        mirror: draft.mirror
      };
      if (draft.ssids.length > 1) {
        const ids = await saveWifiSchedulesForAll(draft.ssids, t, client);
        toast(
          tr('wifisched.savedAll', 'Saved separate schedules for {count} Wi-Fi networks.', { count: ids.length }),
          'success'
        );
      } else {
        await saveWifiSchedule({ ...(draft.id ? { id: draft.id } : {}), ssid: draft.ssids[0] ?? '', ...t }, client);
        toast(tr('wifisched.saved', 'Wi-Fi schedule saved.'), 'success');
      }
      formOpen = false;
      pending = null;
      await afterChange();
    } catch (e) {
      toast(errorText(e, tr('wifisched.saveFailed', 'Could not save Wi-Fi schedule.')), 'error');
    } finally {
      busy = false;
    }
  }

  async function afterChange() {
    if (mirrors) await syncAps(false);
    await load();
  }

  function toggleEnabled(s: WifiSchedule, checked: boolean) {
    if (readOnly || busy) return;
    requestSave({
      id: s.id,
      ssids: [s.ssid],
      enabled: checked,
      days: s.days,
      offFrom: s.offFrom,
      offTo: s.offTo,
      mirror: s.mirror
    });
  }

  async function confirmDelete() {
    if (!delTarget || readOnly) return;
    busy = true;
    try {
      await deleteWifiSchedule(delTarget.id, client);
      delTarget = null;
      toast(tr('wifisched.deleted', 'Wi-Fi schedule removed.'), 'success');
      await afterChange();
    } catch (e) {
      toast(errorText(e, tr('wifisched.deleteFailed', 'Could not remove Wi-Fi schedule.')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

{#if !leftovers || schedules.length > 0 || error}
<div class="panel ws-panel" class:ws-left={leftovers}>
  <div class="panel-h">
    <h2>{leftovers ? tr('wifisched.leftTitle', 'Schedules of this access point') : tr('wifisched.title', 'Wi-Fi Schedule')} <span class="cnt-pill">{schedules.length}</span></h2>
    <div class="ws-head-acts">
      <button class="btn sm" type="button" onclick={load} disabled={loading}>
        <span class="spin-ic" class:spinning={loading}><Icon name="i-refresh" size={14} /></span>{tr(
          'common.refresh',
          'Refresh'
        )}
      </button>
      {#if !readOnly && !formOpen && !leftovers}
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
      <Loading at="wifi-schedules" inline />
    {:else if error}
      <p class="ws-err" role="alert">
        {error} <button class="link-btn" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>
      </p>
    {:else if schedules.length === 0 && !formOpen}
      <div class="ws-empty">
        <span class="ws-empty-ico"><Icon name="i-schedule" size={18} /></span>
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
      {#if leftovers}
        <p class="hint ws-left-why">
          {tr(
            'wifisched.leftWhy',
            'These were made here, not on the Gateway, and still turn Wi-Fi off. Remove the ones you do not want.'
          )}
        </p>
      {/if}
      <div class="ws-list">
        {#each schedules as s (s.id)}
          <WifiScheduleRow
            {s}
            {now}
            {readOnly}
            {busy}
            {formOpen}
            removeOnly={leftovers}
            orphan={!uniqueSsids.includes(s.ssid)}
            onToggle={(on) => toggleEnabled(s, on)}
            onEdit={() => openEdit(s)}
            onRemove={() => (delTarget = s)}
          />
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
          adoptedAps={onAp ? 0 : adopted.length}
          {onAp}
          onSave={requestSave}
          onCancel={() => (formOpen = false)}
        />
      {/key}
    {/if}

    {#if mirrors && !error && !loading && (schedules.some((x) => x.mirror) || apRows.some((r) => r.changed > 0))}
      <WifiScheduleApStatus
        rows={apRows}
        checking={apChecking}
        {busy}
        {readOnly}
        onSignedIn={() => syncAps(true)}
        onUpdate={async () => {
          await syncAps(false);
          await syncAps(true);
        }}
      />
    {/if}
  </div>
</div>
{/if}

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
  /* As wide as the "Managed by Gateway" panel above it. */
  .ws-left {
    max-width: 720px;
    margin-top: 18px;
  }
  .ws-left-why {
    margin: 0 0 12px;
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
  .ws-empty-ico {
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
</style>
