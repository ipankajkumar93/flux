<script lang="ts">
  // Configuration snapshots on the router (U-TD7b): take, schedule, download (optionally encrypted in
  // the browser), restore (staged into the Changes Bar, never applied here) and delete.
  import { onMount } from 'svelte';
  import { tr } from '../../lib/i18n';
  import { errorText } from '../../lib/errors';
  import { toast } from '../../lib/toast';
  import { formatBytes } from '../../lib/net';
  import {
    createSnapshot,
    deleteSnapshot,
    encryptSnapshot,
    getSnapshot,
    listSnapshots,
    loadSnapshotSchedule,
    saveSnapshotSchedule,
    triggerJsonDownload,
    type SnapshotMeta,
    type SnapshotSchedule
  } from '../../lib/snapshots';
  import Modal from '../Modal.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import Icon from '../Icon.svelte';
  import SnapshotPackages from './SnapshotPackages.svelte';
  import SnapshotCopies from './SnapshotCopies.svelte';
  import { latestOf } from '../../lib/snapshotCopies';
  import { session } from '../../lib/stores';
  import SnapshotRestore from './SnapshotRestore.svelte';

  const uid = $props.id();
  let snaps = $state<SnapshotMeta[]>([]);
  let schedule = $state<SnapshotSchedule>('off');
  let loading = $state(true);
  let loadError = $state('');
  let busy = $state(false);
  let pass = $state('');
  let pass2 = $state('');
  let deleteId = $state<string | null>(null);
  let plainId = $state<string | null>(null);
  let restoreTarget = $state<SnapshotMeta | null>(null);

  const passMismatch = $derived(pass !== '' && pass2 !== pass);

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
        if (andDownload) requestDownload(res.id);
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

  /** A plain download holds Wi-Fi passwords and keys readable by anyone: ask first. */
  function requestDownload(id: string) {
    if (passMismatch) {
      toast(tr('firmware.snapPassMismatch', 'The two passphrases do not match.'), 'error');
      return;
    }
    if (pass) void download(id);
    else plainId = id;
  }

  const download = (id: string) =>
    run(
      async () => {
        const raw = JSON.stringify(await getSnapshot(id), null, 2);
        if (pass) {
          triggerJsonDownload(
            `flux-snapshot-${id}.enc.json`,
            JSON.stringify(await encryptSnapshot(raw, pass), null, 2)
          );
          toast(tr('firmware.snapDownloadedEnc', 'Encrypted snapshot downloaded'), 'success');
        } else {
          triggerJsonDownload(`flux-snapshot-${id}.json`, raw);
          toast(tr('firmware.snapDownloaded', 'Snapshot downloaded'), 'success');
        }
      },
      tr('firmware.snapDownloadFailed', 'Could not download snapshot')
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
    <button
      class="btn sm primary snp-take"
      type="button"
      onclick={() => take(false)}
      disabled={busy || loading || !!loadError}
    >
      {tr('firmware.takeSnapshot', 'Take snapshot')}
    </button>
  </div>
  <div class="panel-b">
    {#if loading}
      <div class="skel snp-skel"></div>
    {:else if loadError}
      <div class="snp-err">
        <p role="alert">{loadError}</p>
        <button class="btn sm" type="button" onclick={load}>
          <Icon name="i-refresh" size={14} />{tr('common.retry', 'Retry')}
        </button>
      </div>
    {:else}
      <div class="form-row">
        <label class="lbl" for="{uid}-sched">{tr('firmware.snapSchedule', 'Automatic schedule')}</label>
        <div class="ctl">
          <select id="{uid}-sched" value={schedule} onchange={changeSchedule} disabled={busy}>
            <option value="off">{tr('common.off', 'Off')}</option>
            <option value="daily">{tr('firmware.schedDaily', 'Daily (03:00)')}</option>
            <option value="weekly">{tr('firmware.schedWeekly', 'Weekly (Sunday 03:00)')}</option>
            <option value="monthly">{tr('firmware.schedMonthly', 'Monthly (1st 03:00)')}</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <label class="lbl" for="{uid}-pass">{tr('firmware.snapPass', 'Download passphrase')}</label>
        <div class="ctl snp-pass">
          <PasswordInput
            id="{uid}-pass"
            bind:value={pass}
            policy={false}
            autocomplete="new-password"
            placeholder={tr('firmware.snapPassHint', 'Optional (AES-GCM in browser)')}
          />
          {#if pass}
            <label class="sr-only" for="{uid}-pass2">{tr('firmware.snapPassAgain', 'Repeat passphrase')}</label>
            <PasswordInput
              id="{uid}-pass2"
              bind:value={pass2}
              policy={false}
              autocomplete="new-password"
              placeholder={tr('firmware.snapPassAgain', 'Repeat passphrase')}
            />
            {#if passMismatch}<span class="snp-bad" role="alert">
                {tr('firmware.snapPassMismatch', 'The two passphrases do not match.')}
              </span>{/if}
          {/if}
        </div>
      </div>
      {#if snaps.length === 0}
        <p class="hint snp-empty">{tr('firmware.noSnapshots', 'No snapshots saved yet (keeps last 5, max 1 MB).')}</p>
      {:else}
        {#each snaps as s (s.id)}
          <div class="form-row">
            <div class="lbl snp-meta">
              <span>{s.label}</span><span class="hint">
                {new Date(s.ts * 1000).toLocaleString()} · {formatBytes(s.bytes)}
              </span>
            </div>
            <div class="ctl snp-acts">
              <button class="btn sm" type="button" onclick={() => (restoreTarget = s)} disabled={busy}>
                {tr('firmware.previewRestore', 'Restore…')}
              </button>
              <button class="btn sm" type="button" onclick={() => requestDownload(s.id)} disabled={busy}>
                {tr('firmware.download', 'Download')}
              </button>
              <button class="btn sm danger" type="button" onclick={() => (deleteId = s.id)} disabled={busy}>
                {tr('common.delete', 'Delete')}
              </button>
            </div>
          </div>
        {/each}
      {/if}
      <div class="form-actions">
        <button class="btn" type="button" onclick={() => take(true)} disabled={busy}>
          {tr('firmware.snapAndDownload', 'Take snapshot + download')}
        </button>
      </div>
      <SnapshotCopies latestId={latestOf(snaps)?.id ?? ''} readOnly={$session.readOnly === true} />
      <SnapshotPackages />
    {/if}
  </div>
</div>

<SnapshotRestore target={restoreTarget} onDone={() => (restoreTarget = null)} />

<Modal
  open={plainId !== null}
  title={tr('firmware.snapPlainTitle', 'Download without encryption?')}
  message={tr(
    'firmware.snapPlainMsg',
    'The file holds your Wi-Fi passwords, VPN keys and other secrets in readable form. Anyone who gets the file can read them. Set a passphrase to encrypt it instead.'
  )}
  confirmLabel={tr('firmware.snapPlainOk', 'Download anyway')}
  danger={true}
  onCancel={() => (plainId = null)}
  onConfirm={() => {
    const id = plainId;
    plainId = null;
    if (id) void download(id);
  }}
/>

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
    margin-left: auto;
  }
  .snp-skel {
    height: 140px;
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
  }
  .snp-err p,
  .snp-bad {
    color: var(--crit-text);
  }
  .snp-pass {
    display: grid;
    gap: 8px;
    width: 100%;
    max-width: 320px;
  }
  .snp-bad {
    font-size: 12.5px;
  }
  .snp-empty {
    margin: 8px 0 0;
  }
  .snp-meta {
    display: grid;
    gap: 2px;
  }
  .snp-acts {
    justify-content: flex-end;
    gap: 6px;
    flex-wrap: wrap;
  }
</style>
