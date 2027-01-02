<script lang="ts">
  // Configuration snapshots on the router (U-TD7b): take, schedule, download (SnapshotDownload),
  // restore (staged into the Changes Bar, never applied here) and delete.
  import { onMount } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { errorText } from '../../lib/errors';
  import { toast } from '../../lib/toast';
  import { formatBytes } from '../../lib/net';
  import {
    createSnapshot,
    deleteSnapshot,
    listSnapshots,
    loadSnapshotSchedule,
    saveSnapshotSchedule,
    type SnapshotMeta,
    type SnapshotSchedule
  } from '../../lib/snapshots';
  import Modal from '../Modal.svelte';
  import Icon from '../Icon.svelte';
  import SnapshotCopies from './SnapshotCopies.svelte';
  import SnapshotDownload from './SnapshotDownload.svelte';
  import { latestOf } from '../../lib/snapshotCopies';
  import { session } from '../../lib/stores';
  import SnapshotRestore from './SnapshotRestore.svelte';
  import Loading from '../Loading.svelte';

  const uid = $props.id();
  let snaps = $state<SnapshotMeta[]>([]);
  let schedule = $state<SnapshotSchedule>('off');
  let loading = $state(true);
  let loadError = $state('');
  let busy = $state(false);
  let deleteId = $state<string | null>(null);
  let downloadId = $state<string | null>(null);
  let restoreTarget = $state<SnapshotMeta | null>(null);

  async function load() {
    loading = true;
    loadError = '';
    try {
      [snaps, schedule] = await Promise.all([listSnapshots(), loadSnapshotSchedule()]);
    } catch (e) {
      loadError = errorText(e, tr('firmware.snapLoadFailed', 'Could not read the snapshots on the router.'));
    } finally {
      loading = false;
    }
  }
  onMount(load);

  async function run(fn: () => Promise<void>, failText: string) {
    busy = true;
    try {
      await fn();
    } catch (e) {
      toast(errorText(e, failText), 'error');
    } finally {
      busy = false;
    }
  }

  const changeSchedule = (e: Event) =>
    run(
      async () => {
        const val = (e.currentTarget as HTMLSelectElement).value as SnapshotSchedule;
        await saveSnapshotSchedule(val);
        schedule = val;
        toast(
          val === 'off'
            ? tr('firmware.snapSchedOff', 'Scheduled snapshots turned off')
            : tr('firmware.snapSchedSaved', 'Snapshot schedule saved'),
          'success'
        );
      },
      tr('firmware.snapSchedFailed', 'Could not update snapshot schedule')
    );

  const take = (andDownload: boolean) =>
    run(
      async () => {
        const label = andDownload
          ? tr('firmware.snapLabelUpgrade', 'Before upgrade')
          : tr('firmware.snapLabelManual', 'Manual snapshot');
        const res = await createSnapshot(label, andDownload ? 'pre-upgrade' : 'manual');
        await load();
        if (andDownload) downloadId = res.id;
        else
          toast(
            res.dedup
              ? tr('firmware.snapUnchanged', 'Unchanged since last snapshot')
              : tr('firmware.snapSaved', 'Snapshot saved'),
            'success'
          );
      },
      tr('firmware.snapFailed', 'Could not create snapshot')
    );

  const confirmDelete = () =>
    run(
      async () => {
        const id = deleteId;
        deleteId = null;
        if (!id) return;
        await deleteSnapshot(id);
        toast(tr('firmware.snapDeleted', 'Snapshot deleted'), 'success');
        await load();
      },
      tr('firmware.snapDeleteFailed', 'Could not delete snapshot')
    );
</script>

<div class="panel narrow snp">
  <div class="panel-h">
    <h2>{tr('firmware.snapshots', 'Snapshots')} <span class="cnt-pill">{snaps.length}</span></h2>
    <div class="snp-take">
      <button class="btn sm" type="button" onclick={() => take(true)} disabled={busy || loading || !!loadError}>
        {tr('firmware.snapAndDownload', 'Take snapshot + download')}
      </button>
      <button
        class="btn sm primary"
        type="button"
        onclick={() => take(false)}
        disabled={busy || loading || !!loadError}
      >
        {tr('firmware.takeSnapshot', 'Take snapshot')}
      </button>
    </div>
  </div>
  <div class="panel-b">
    {#if loading}
      <Loading at="snapshots" inline />
    {:else if loadError}
      <div class="snp-err">
        <p role="alert">{loadError}</p>
        <button class="btn sm" type="button" onclick={load}>
          <Icon name="i-refresh" size={14} />{tr('common.retry', 'Retry')}
        </button>
      </div>
    {:else}
      {#if snaps.length === 0}
        <p class="snp-empty">
          {tr(
            'firmware.snapEmpty',
            'No snapshots yet. A snapshot saves this router’s settings so you can go back to them. The last 5 are kept.'
          )}
        </p>
      {:else}
        <ul class="snp-list">
          {#each snaps as s (s.id)}
            <li>
              <div class="snp-meta">
                <b>{s.label}</b>
                <span class="hint">{new Date(s.ts * 1000).toLocaleString()} · {formatBytes(s.bytes)}</span>
              </div>
              <div class="snp-acts">
                <button class="btn sm" type="button" onclick={() => (restoreTarget = s)} disabled={busy}>
                  {tr('firmware.previewRestore', 'Restore…')}
                </button>
                <button class="btn sm" type="button" onclick={() => (downloadId = s.id)} disabled={busy}>
                  {tr('firmware.download', 'Download')}
                </button>
                <button
                  class="btn icon-only ghost"
                  type="button"
                  title={tr('common.delete', 'Delete')}
                  aria-label={tr('firmware.deleteSnap', 'Delete {v}', { v: s.label })}
                  onclick={() => (deleteId = s.id)}
                  disabled={busy}
                >
                  <Icon name="i-trash" size={15} />
                </button>
              </div>
            </li>
          {/each}
        </ul>
      {/if}
      <div class="snp-sched">
        <label for="{uid}-sched">{tr('firmware.snapSchedule', 'Automatic schedule')}</label>
        <select id="{uid}-sched" value={schedule} onchange={changeSchedule} disabled={busy}>
          <option value="off">{tr('common.off', 'Off')}</option>
          <option value="daily">{tr('firmware.schedDaily', 'Daily (03:00)')}</option>
          <option value="weekly">{tr('firmware.schedWeekly', 'Weekly (Sunday 03:00)')}</option>
          <option value="monthly">{tr('firmware.schedMonthly', 'Monthly (1st 03:00)')}</option>
        </select>
      </div>
      <SnapshotCopies latestId={latestOf(snaps)?.id ?? ''} readOnly={$session.readOnly === true} />
    {/if}
  </div>
</div>

<SnapshotRestore target={restoreTarget} onDone={() => (restoreTarget = null)} />
<SnapshotDownload id={downloadId} onDone={() => (downloadId = null)} />

<Modal
  open={deleteId !== null}
  title={tr('firmware.deleteSnapTitle', 'Delete snapshot?')}
  message={tr('firmware.deleteSnapMsg', 'Remove this snapshot from the router? Downloaded copies are unaffected.')}
  confirmLabel={tr('common.delete', 'Delete')}
  danger={true}
  {busy}
  onCancel={() => (deleteId = null)}
  onConfirm={confirmDelete}
/>

<style>
  .snp {
    margin-bottom: 16px;
  }
  .snp-take {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-left: auto;
  }
  .snp-err {
    display: grid;
    justify-items: center;
    gap: 10px;
    padding: 20px;
    text-align: center;
  }
  .snp-err p {
    margin: 0;
    color: var(--crit-text);
  }
  .snp-empty {
    margin: 0;
    padding: 4px 0 18px;
    color: var(--muted);
  }
  .snp-list {
    list-style: none;
    margin: -8px 0 0;
    padding: 0;
  }
  .snp-list li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 16px;
    padding: 12px 0;
    border-bottom: 1px solid var(--line-soft);
  }
  .snp-meta {
    display: grid;
    flex: 1 1 200px;
    gap: 2px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .snp-meta b {
    font-weight: 600;
  }
  .snp-acts {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .snp-acts .btn.sm {
    min-width: 96px;
  }
  .snp-sched {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 16px;
    padding: 14px 0 0;
  }
  .snp-empty + .snp-sched {
    border-top: 1px solid var(--line-soft);
  }
  .snp-sched label {
    font-size: 14px;
    font-weight: 500;
  }
  .snp-sched select {
    flex: 0 1 230px;
    min-width: 0;
  }
  @media (max-width: 520px) {
    .snp-take {
      width: 100%;
      margin-left: 0;
    }
    .snp-take .btn {
      flex: 1 1 auto;
    }
    .snp-sched select {
      flex: 1 1 100%;
    }
    .snp-acts {
      flex: 1 1 100%;
    }
    .snp-acts .btn.sm {
      flex: 1 1 0;
    }
  }
</style>
