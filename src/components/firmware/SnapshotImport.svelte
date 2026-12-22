<script lang="ts">
  // Restore a snapshot that came from outside this router's store (a file, a USB drive or another
  // router; U-SNAP-MORE): preview against the live configs, warn about another model, then stage into
  // the Changes Bar. Nothing is applied here; Apply keeps its rollback protection.
  import { tr } from '../../lib/i18n';
  import { errorText } from '../../lib/errors';
  import { toast } from '../../lib/toast';
  import { fetchPendingDiffs } from '../../lib/uciTx';
  import {
    previewImported,
    stageImportedRestore,
    type ImportPreview,
    type ImportedSnapshot
  } from '../../lib/snapshotCopies';
  import Modal from '../Modal.svelte';

  interface Props {
    /** The snapshot to restore, or null when nothing is being restored. */
    source: ImportedSnapshot | null;
    /** Where it came from, for the dialog ("file name", "USB drive", "Attic AP"). */
    origin: string;
    onDone: () => void;
  }
  let { source, origin, onDone }: Props = $props();

  let preview = $state<ImportPreview | null>(null);
  let otherDeviceOk = $state(false);
  let busy = $state(false);

  // Restore stages on top of the Changes Bar: refuse while other edits wait, so they never mix.
  $effect(() => {
    const s = source;
    preview = null;
    otherDeviceOk = false;
    if (!s) return;
    let live = true;
    void (async () => {
      try {
        if ((await fetchPendingDiffs()).length) {
          toast(
            tr('firmware.snapStagedFirst', 'Apply or discard the changes waiting in the Changes Bar first.'),
            'warning'
          );
          onDone();
          return;
        }
        const p = await previewImported(s);
        if (live) preview = p;
      } catch (e) {
        toast(errorText(e, tr('firmware.snapPreviewFailed', 'Could not preview snapshot differences')), 'error');
        onDone();
      }
    })();
    return () => {
      live = false;
    };
  });

  async function confirm() {
    if (!source || !preview) return;
    busy = true;
    try {
      const res = await stageImportedRestore(source, { allowOtherDevice: otherDeviceOk });
      await fetchPendingDiffs().catch(() => []);
      toast(
        res.stagedCount > 0
          ? tr('firmware.snapStaged', 'Staged {count} change(s) — review and apply in the Changes Bar.', {
              count: res.stagedCount
            })
          : tr('firmware.snapNoDiff', 'Current configuration already matches this snapshot.'),
        res.stagedCount > 0 ? 'success' : 'info'
      );
    } catch (e) {
      await fetchPendingDiffs().catch(() => []);
      toast(errorText(e, tr('firmware.snapRestoreFailed', 'Could not stage snapshot restore')), 'error');
    } finally {
      busy = false;
      onDone();
    }
  }

  const when = $derived(source?.ts ? new Date(source.ts * 1000).toLocaleString() : '—');
  const message = $derived(
    source && preview
      ? preview.plans.length
        ? tr(
            'firmware.importMsg',
            '“{label}” from {origin} ({when}) changes: {configs}. The changes are staged in the Changes Bar so you can review and apply them with rollback protection.',
            { label: source.label || source.id, origin, when, configs: preview.plans.map((p) => p.cfg).join(', ') }
          )
        : tr('firmware.restoreSnapNone', 'No files differ from this snapshot.')
      : ''
  );
</script>

<Modal
  open={!!source && !!preview}
  title={tr('firmware.importTitle', 'Restore this snapshot?')}
  {message}
  confirmLabel={tr('firmware.stageRestore', 'Stage changes')}
  confirmDisabled={!preview || preview.plans.length === 0 || (!preview.sameDevice && !otherDeviceOk)}
  {busy}
  onCancel={onDone}
  onConfirm={confirm}
>
  {#if preview && preview.nonUciFiles.length > 0}
    <p class="hint si-note">
      {tr('firmware.importNonUci', 'Not restored here (restore them by hand if you need them): {files}.', {
        files: preview.nonUciFiles.join(', ')
      })}
    </p>
  {/if}
  {#if preview && !preview.sameDevice}
    <div class="caution si-dev">
      <p>
        {tr(
          'firmware.snapDevWarn',
          'Taken on {from} ({release}); this router is {model}. Network ports, radios and switch settings may not fit and could cut you off until rollback.',
          {
            from: preview.fromModel || tr('firmware.snapUnknownModel', 'different or unknown model'),
            release: source?.manifest.release || '—',
            model: preview.model || '—'
          }
        )}
      </p>
      <label class="si-check">
        <input type="checkbox" bind:checked={otherDeviceOk} />
        {tr('firmware.snapDevOk', 'Restore onto this router anyway')}
      </label>
    </div>
  {/if}
</Modal>

<style>
  .si-note {
    margin: 0 0 12px;
  }
  .si-dev {
    display: grid;
    gap: 10px;
    margin-bottom: 14px;
  }
  .si-dev p {
    margin: 0;
  }
  .si-check {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    cursor: pointer;
  }
</style>
