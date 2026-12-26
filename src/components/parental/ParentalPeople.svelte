<script lang="ts">
  // People tab inside Parental Controls (U-TD10): group devices by person, timed pause, and bedtime.
  import { onMount } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import {
    bedtimeDrafts,
    deletePerson,
    isPauseActive,
    loadPeopleState,
    pausePerson,
    resumePerson,
    saveBedtime,
    savePerson,
    type BedtimeDraft,
    type PauseMode,
    type PauseRule,
    type PeopleState,
    type Person
  } from '../../lib/people';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import PersonCard from './PersonCard.svelte';
  import PersonForm from './PersonForm.svelte';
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

  let bedDrafts = $state<Record<string, BedtimeDraft>>({});

  const readOnly = $derived($session.readOnly);
  // HW-57: a Monitored AP with its DHCP off cannot enforce a pause or bedtime (ParentalOnGateway explains
  // why): new ones are disabled; Resume and turning a bedtime off stay.
  const pauseLocked = $derived($monitoredDhcpOff);


  async function load() {
    loading = true;
    error = '';
    try {
      peopleState = await loadPeopleState();
      bedDrafts = bedtimeDrafts(peopleState);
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

  function deviceLabel(mac: string): string {
    const hit = devices.find((d) => d.mac.toUpperCase() === mac.toUpperCase());
    return hit ? `${hit.name} (${mac})` : mac;
  }

  /** One save: buttons off while it runs, then the message and a fresh read. */
  async function run(work: () => Promise<unknown>, ok: string, fail: string) {
    if (readOnly) return;
    busy = true;
    try {
      await work();
      toast(ok, 'success');
      await load();
    } catch (e) {
      toast(errorText(e, fail), 'error');
    } finally {
      busy = false;
    }
  }

  const submitPerson = () =>
    run(
      async () => {
        await savePerson({ ...(editingId ? { id: editingId } : {}), name: formName, macs: formMacs });
        showForm = false;
      },
      tr('people.saved', 'Person saved.'),
      tr('people.saveFailed', 'Could not save person.')
    );

  async function confirmDelete() {
    const p = delTarget;
    if (!p) return;
    await run(
      async () => {
        await deletePerson(p.id);
        delTarget = null;
      },
      tr('people.deleted', 'Removed {name} and their pause/bedtime rules.', { name: p.name }),
      tr('people.deleteFailed', 'Could not remove person.')
    );
  }

  async function doPause(p: Person, mode: PauseMode) {
    if (pauseLocked) return;
    await run(
      () => pausePerson(p.id, mode),
      tr('people.paused', 'Internet paused for {name}.', { name: p.name }),
      tr('people.pauseFailed', 'Could not pause internet.')
    );
  }

  const doResume = (p: Person) =>
    run(
      () => resumePerson(p.id),
      tr('people.resumed', 'Internet resumed for {name}.', { name: p.name }),
      tr('people.resumeFailed', 'Could not resume internet.')
    );

  async function doSaveBedtime(p: Person) {
    const d = bedDrafts[p.id];
    if (!d || !parentalChangeAllowed(pauseLocked, d.enabled)) return;
    await run(
      () => saveBedtime(p.id, $state.snapshot(d)),
      tr('people.bedtimeSaved', 'Bedtime updated for {name}.', { name: p.name }),
      tr('people.bedtimeFailed', 'Could not save bedtime.')
    );
  }

  function pauseText(r: PauseRule | undefined): string {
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
            <PersonCard
              person={p}
              pauseText={pauseText(peopleState.pauses[p.id])}
              bind:bedtime={bedDrafts[p.id]}
              {deviceLabel}
              {busy}
              {pauseLocked}
              onPause={(mode) => void doPause(p, mode)}
              onResume={() => void doResume(p)}
              onEdit={() => openEdit(p)}
              onRemove={() => (delTarget = p)}
              onSaveBedtime={() => void doSaveBedtime(p)}
            />
          {/each}
        </div>
      {/if}

      {#if showForm && !readOnly}
        <PersonForm
          editing={Boolean(editingId)}
          separated={peopleState.people.length > 0}
          {devices}
          bind:name={formName}
          bind:macs={formMacs}
          {busy}
          onCancel={() => (showForm = false)}
          onSave={() => void submitPerson()}
        />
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
  .pp-limits {
    margin: 14px 0 0;
  }
</style>
