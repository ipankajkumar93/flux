<script lang="ts">
  // People tab inside Parental Controls (U-TD10): group devices by person, timed pause, and bedtime.
  import { onMount } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import {
    DAYS,
    dayShortLabel,
    deletePerson,
    isPauseActive,
    loadPeopleState,
    pausePerson,
    resumePerson,
    saveBedtime,
    savePerson,
    type BedtimeRule,
    type DayKey,
    type PauseMode,
    type PeopleState,
    type Person
  } from '../../lib/people';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import { monitoredDhcpOff, parentalChangeAllowed } from '../../lib/meshMembership';

  let { devices }: { devices: { mac: string; name: string }[] } = $props();

  let peopleState = $state<PeopleState>({
    people: [],
    pauses: {},
    bedtimes: {},
    flowOffloadingHw: false,
    flowOffloading: false
  });
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);

  let editingId = $state('');
  let formName = $state('');
  let formMacs = $state<string[]>([]);
  let showForm = $state(false);
  let delTarget = $state<Person | null>(null);

  let bedDrafts = $state<Record<string, { enabled: boolean; days: DayKey[]; from: string; to: string }>>({});

  const readOnly = $derived($session.readOnly);
  // HW-57: a Monitored AP with its DHCP off cannot enforce a pause or bedtime (ParentalOnGateway explains
  // why): new ones are disabled; Resume and turning a bedtime off stay.
  const pauseLocked = $derived($monitoredDhcpOff);
  const pauseTip = $derived(pauseLocked ? tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.') : undefined);

  function syncDrafts(st: PeopleState) {
    const next: Record<string, { enabled: boolean; days: DayKey[]; from: string; to: string }> = {};
    for (const p of st.people) {
      const b: BedtimeRule | undefined = st.bedtimes[p.id];
      next[p.id] = {
        enabled: b?.enabled ?? false,
        days: b?.days.length ? [...b.days] : ['mon', 'tue', 'wed', 'thu', 'fri'],
        from: b?.from ?? '21:00',
        to: b?.to ?? '07:00'
      };
    }
    bedDrafts = next;
  }

  async function load() {
    loading = true;
    error = '';
    try {
      peopleState = await loadPeopleState();
      syncDrafts(peopleState);
    } catch (e) {
      error = errorText(e, tr('people.loadFailed', 'Could not load people settings from the router.'));
    } finally {
      loading = false;
    }
  }
  onMount(load);

  function openNew() {
    editingId = '';
    formName = '';
    formMacs = [];
    showForm = true;
  }

  function openEdit(p: Person) {
    editingId = p.id;
    formName = p.name;
    formMacs = [...p.macs];
    showForm = true;
  }

  function toggleFormMac(mac: string) {
    const norm = mac.toUpperCase();
    formMacs = formMacs.includes(norm) ? formMacs.filter((m) => m !== norm) : [...formMacs, norm];
  }

  function deviceLabel(mac: string): string {
    const hit = devices.find((d) => d.mac.toUpperCase() === mac.toUpperCase());
    return hit ? `${hit.name} (${mac})` : mac;
  }

  async function submitPerson() {
    if (readOnly) return;
    busy = true;
    try {
      await savePerson({ ...(editingId ? { id: editingId } : {}), name: formName, macs: formMacs });
      showForm = false;
      toast(tr('people.saved', 'Person saved.'), 'success');
      await load();
    } catch (e) {
      toast(errorText(e, tr('people.saveFailed', 'Could not save person.')), 'error');
    } finally {
      busy = false;
    }
  }

  async function confirmDelete() {
    if (!delTarget || readOnly) return;
    busy = true;
    try {
      await deletePerson(delTarget.id);
      toast(tr('people.deleted', 'Removed {name} and their pause/bedtime rules.', { name: delTarget.name }), 'success');
      delTarget = null;
      await load();
    } catch (e) {
      toast(errorText(e, tr('people.deleteFailed', 'Could not remove person.')), 'error');
    } finally {
      busy = false;
    }
  }

  async function doPause(p: Person, mode: PauseMode) {
    if (pauseLocked) return;
    if (readOnly) return;
    busy = true;
    try {
      await pausePerson(p.id, mode);
      toast(tr('people.paused', 'Internet paused for {name}.', { name: p.name }), 'success');
      await load();
    } catch (e) {
      toast(errorText(e, tr('people.pauseFailed', 'Could not pause internet.')), 'error');
    } finally {
      busy = false;
    }
  }

  async function doResume(p: Person) {
    if (readOnly) return;
    busy = true;
    try {
      await resumePerson(p.id);
      toast(tr('people.resumed', 'Internet resumed for {name}.', { name: p.name }), 'success');
      await load();
    } catch (e) {
      toast(errorText(e, tr('people.resumeFailed', 'Could not resume internet.')), 'error');
    } finally {
      busy = false;
    }
  }

  function toggleDay(pid: string, day: DayKey) {
    const d = bedDrafts[pid];
    if (!d) return;
    const days = d.days.includes(day)
      ? d.days.filter((x) => x !== day)
      : DAYS.filter((x) => x === day || d.days.includes(x));
    bedDrafts = { ...bedDrafts, [pid]: { ...d, days } };
  }

  async function doSaveBedtime(p: Person) {
    const d = bedDrafts[p.id];
    if (!d || readOnly || !parentalChangeAllowed(pauseLocked, d.enabled)) return;
    busy = true;
    try {
      await saveBedtime(p.id, d);
      toast(tr('people.bedtimeSaved', 'Bedtime updated for {name}.', { name: p.name }), 'success');
      await load();
    } catch (e) {
      toast(errorText(e, tr('people.bedtimeFailed', 'Could not save bedtime.')), 'error');
    } finally {
      busy = false;
    }
  }

  function pauseText(pid: string): string {
    const r = peopleState.pauses[pid];
    if (!r || !isPauseActive(r)) return '';
    if (r.until === 0) return tr('people.pausedForever', 'Paused until resumed');
    return tr('people.pausedUntil', 'Paused until {time}', {
      time: new Date(r.until * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    });
  }
</script>

<div class="pp-wrap">
  {#if peopleState.flowOffloadingHw || peopleState.flowOffloading}
    <div class="note pp-warn" role="status">
      <Icon name="i-warn" size={16} />
      <span>
        {tr(
          'people.offloadWarn',
          'Flow offloading is on (Security & Firewall): connections that are already open keep running after a pause or at bedtime until they end. New connections are blocked.'
        )}
      </span>
    </div>
  {/if}

  <div class="panel">
    <div class="panel-h">
      <h2>{tr('people.title', 'People')} <span class="cnt-pill">{peopleState.people.length}</span></h2>
      <div class="pp-head-acts">
        <button class="btn sm" type="button" onclick={load} disabled={loading}>
          <Icon name="i-refresh" size={14} />{tr('common.refresh', 'Refresh')}
        </button>
        {#if !readOnly}
          <button class="btn sm primary" type="button" onclick={openNew} disabled={busy}>
            {tr('people.addPerson', 'Add person')}
          </button>
        {/if}
      </div>
    </div>

    <div class="panel-b">
      {#if loading && peopleState.people.length === 0}
        <p class="hint">{tr('common.loading', 'Loading…')}</p>
      {:else if error}
        <p class="pp-err">{error}</p>
      {:else if peopleState.people.length === 0 && !showForm}
        <p class="hint">
          {tr(
            'people.empty',
            'Group a person’s phones, tablets, and laptops to pause all of them at once or set a bedtime. Router DHCP/DNS and same-network devices stay reachable.'
          )}
        </p>
      {:else}
        <div class="pp-list">
          {#each peopleState.people as p (p.id)}
            {@const paused = isPauseActive(peopleState.pauses[p.id])}
            {@const d = bedDrafts[p.id]}
            <div class="pp-card">
              <div class="pp-top">
                <div>
                  <div class="pp-name">
                    <b>{p.name}</b>
                    {#if paused}
                      <span class="statechip st-sched">{pauseText(p.id)}</span>
                    {/if}
                  </div>
                  <div class="pp-macs">
                    {#each p.macs as m (m)}
                      <span class="cnt-pill mono">{deviceLabel(m)}</span>
                    {/each}
                  </div>
                </div>
                {#if !readOnly}
                  <div class="pp-acts">
                    {#if paused}
                      <button class="btn sm good" type="button" onclick={() => doResume(p)} disabled={busy}>
                        {tr('people.resume', 'Resume')}
                      </button>
                    {:else}
                      <button class="btn sm" type="button" onclick={() => doPause(p, '1h')} disabled={busy || pauseLocked} title={pauseTip}>
                        {tr('people.pause1h', 'Pause 1h')}
                      </button>
                      <button class="btn sm" type="button" onclick={() => doPause(p, 'morning')} disabled={busy || pauseLocked} title={pauseTip}>
                        {tr('people.pauseMorning', 'Until 7am')}
                      </button>
                      <button class="btn sm warn" type="button" onclick={() => doPause(p, 'forever')} disabled={busy || pauseLocked} title={pauseTip}>
                        {tr('people.pauseForever', 'Pause')}
                      </button>
                    {/if}
                    <button class="btn sm" type="button" onclick={() => openEdit(p)} disabled={busy}>
                      {tr('common.edit', 'Edit')}
                    </button>
                    <button class="btn sm danger" type="button" onclick={() => (delTarget = p)} disabled={busy}>
                      {tr('common.remove', 'Remove')}
                    </button>
                  </div>
                {/if}
              </div>

              {#if d}
                <div class="pp-bed">
                  <label class="pp-check">
                    <input type="checkbox" bind:checked={d.enabled} disabled={readOnly || busy || (pauseLocked && !d.enabled)} />
                    <span>{tr('people.bedtime', 'Bedtime')}</span>
                  </label>
                  <div class="pp-days">
                    {#each DAYS as day (day)}
                      <button
                        type="button"
                        class="btn sm"
                        class:primary={d.days.includes(day)}
                        aria-pressed={d.days.includes(day)}
                        disabled={readOnly || busy || !d.enabled || pauseLocked}
                        onclick={() => toggleDay(p.id, day)}
                      >
                        {dayShortLabel(day)}
                      </button>
                    {/each}
                  </div>
                  <div class="pp-times">
                    <label>
                      {tr('people.from', 'From')}
                      <input type="time" bind:value={d.from} disabled={readOnly || busy || !d.enabled || pauseLocked} />
                    </label>
                    <label>
                      {tr('people.to', 'To')}
                      <input type="time" bind:value={d.to} disabled={readOnly || busy || !d.enabled || pauseLocked} />
                    </label>
                    {#if !readOnly}
                      <button class="btn sm primary" type="button" onclick={() => doSaveBedtime(p)} disabled={busy || (pauseLocked && d.enabled)} title={pauseLocked && d.enabled ? pauseTip : undefined}>
                        {tr('common.save', 'Save')}
                      </button>
                    {/if}
                  </div>
                </div>
              {/if}
            </div>
          {/each}
        </div>
      {/if}

      {#if showForm && !readOnly}
        <div class="pp-form" class:pp-sep={peopleState.people.length > 0}>
          <h3>{editingId ? tr('people.editPerson', 'Edit person') : tr('people.addPerson', 'Add person')}</h3>
          <label class="pp-field">
            <span>{tr('people.name', 'Name')}</span>
            <input
              type="text"
              maxlength="48"
              bind:value={formName}
              placeholder={tr('people.namePlaceholder', 'e.g. Maya')}
            />
          </label>
          <div class="pp-field">
            <span>{tr('people.devices', 'Devices')}</span>
            <div class="pp-mac-grid">
              {#each devices as dev (dev.mac)}
                <label class="pp-check">
                  <input
                    type="checkbox"
                    checked={formMacs.includes(dev.mac.toUpperCase())}
                    onchange={() => toggleFormMac(dev.mac)}
                  />
                  <span>{dev.name} <small class="mono">{dev.mac}</small></span>
                </label>
              {/each}
            </div>
          </div>
          <div class="pp-acts">
            <button class="btn sm" type="button" onclick={() => (showForm = false)} disabled={busy}>
              {tr('common.cancel', 'Cancel')}
            </button>
            <button class="btn sm primary" type="button" onclick={submitPerson} disabled={busy}>
              {tr('common.save', 'Save')}
            </button>
          </div>
        </div>
      {/if}

      <p class="hint pp-limits">
        {tr(
          'people.limitsNote',
          'Matches devices by MAC address, so IPv6 privacy addresses are covered. Bedtimes follow the router’s time zone; a daylight-saving change applies at the next firewall reload.'
        )}
        {#if !peopleState.flowOffloadingHw && !peopleState.flowOffloading}
          {tr('people.stopsOpen', 'Open connections stop too, not only new ones.')}
        {/if}
      </p>
    </div>
  </div>
</div>

<Modal
  open={delTarget !== null}
  danger={true}
  title={tr('people.removeTitle', 'Remove this person?')}
  message={tr('people.removeMsg', 'Removes {name} and deletes their pause and bedtime rules from the router.', {
    name: delTarget?.name ?? ''
  })}
  confirmLabel={tr('common.remove', 'Remove')}
  cancelLabel={tr('common.cancel', 'Cancel')}
  {busy}
  onConfirm={confirmDelete}
  onCancel={() => (delTarget = null)}
/>

<style>
  .pp-wrap {
    display: grid;
    gap: 14px;
  }
  .pp-warn {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .pp-head-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-left: auto;
  }
  .pp-err {
    color: var(--crit-text);
    margin: 0;
  }
  .pp-list {
    display: grid;
    gap: 12px;
  }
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
  .pp-form {
    display: grid;
    gap: 12px;
  }
  .pp-form.pp-sep {
    margin-top: 14px;
    border-top: 1px solid var(--line);
    padding-top: 14px;
  }
  .pp-form h3 {
    margin: 0;
    font-size: 15px;
  }
  .pp-field {
    display: grid;
    gap: 6px;
    font-size: 13px;
  }
  .pp-mac-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr));
    gap: 6px;
  }
  .pp-limits {
    margin: 14px 0 0;
  }
  @media (pointer: coarse) {
    .pp-check {
      min-height: 44px;
    }
  }
</style>
