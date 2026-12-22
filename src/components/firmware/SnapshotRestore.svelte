<script lang="ts">
  // Restore one snapshot (U-TD7b): preview what differs, warn when it came from another model, then
  // stage it into the Changes Bar. Nothing is applied here; Apply keeps its rollback protection.
  import { tr } from '../../lib/i18n';
  import { errorText } from '../../lib/errors';
  import { toast } from '../../lib/toast';
  import { fetchPendingDiffs } from '../../lib/uciTx';
  import { previewSnapshot, stageSnapshotRestore, type SnapshotMeta, type SnapshotPreview } from '../../lib/snapshots';
  import Modal from '../Modal.svelte';

  let { target, onDone }: { target: SnapshotMeta | null; onDone: () => void } = $props();

  let preview = $state<SnapshotPreview | null>(null);
  let otherDeviceOk = $state(false);
  let busy = $state(false);

  // Restore stages on top of the Changes Bar: refuse while other edits wait, so they never mix.
  $effect(() => {
    const t = target;
    preview = null;
    otherDeviceOk = false;
    if (!t) return;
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
        const p = await previewSnapshot(t.id);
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
    if (!target || !preview) return;
    busy = true;
    try {
      const res = await stageSnapshotRestore(target.id, { allowOtherDevice: otherDeviceOk });
      await fetchPendingDiffs().catch(() => []);
      if (res.stagedCount > 0) {
        toast(
          tr('firmware.snapStaged', 'Staged {count} change(s) — review and apply in the Changes Bar.', {
            count: res.stagedCount
          }),
          'success'
        );
      }
      if (res.nonUciFiles.length > 0) {
        toast(
          tr(
            'firmware.snapNonUci',
            'Only non-UCI files differ ({files}); restore them manually or via backup archive.',
            {
              files: res.nonUciFiles.join(', ')
            }
          ),
          'info'
        );
      }
      if (res.stagedCount === 0 && res.nonUciFiles.length === 0) {
        toast(tr('firmware.snapNoDiff', 'Current configuration already matches this snapshot.'), 'info');
      }
    } catch (e) {
      await fetchPendingDiffs().catch(() => []);
      toast(errorText(e, tr('firmware.snapRestoreFailed', 'Could not stage snapshot restore')), 'error');
    } finally {
      busy = false;
      onDone();
    }
  }

  const message = $derived(
    target && preview
      ? preview.changed.length
        ? tr(
            'firmware.restoreSnapMsg',
            'Changed files from "{label}": {files}. UCI changes will be staged into the Changes Bar so you can review and apply them with rollback protection.',
            { label: target.label, files: preview.changed.join(', ') }
          )
        : tr('firmware.restoreSnapNone', 'No files differ from this snapshot.')
      : ''
  );
</script>

<Modal
  open={!!target && !!preview}
  title={tr('firmware.restoreSnapTitle', 'Stage snapshot restore?')}
  {message}
  confirmLabel={tr('firmware.stageRestore', 'Stage changes')}
  confirmDisabled={!preview || preview.changed.length === 0 || (!preview.sameDevice && !otherDeviceOk)}
  {busy}
  onCancel={onDone}
  onConfirm={confirm}
>
  {#if preview && !preview.sameDevice}
    <div class="caution sr-dev">
      <p>
        {tr(
          'firmware.snapDevWarn',
          'Taken on {from} ({release}); this router is {model}. Network ports, radios and switch settings may not fit and could cut you off until rollback.',
          {
            from: preview.fromModel || tr('firmware.snapUnknownModel', 'different or unknown model'),
            release: preview.fromRelease || '—',
            model: preview.model || '—'
          }
        )}
      </p>
      <label class="sr-check">
        <input type="checkbox" bind:checked={otherDeviceOk} />
        {tr('firmware.snapDevOk', 'Restore onto this router anyway')}
      </label>
    </div>
  {/if}
</Modal>

<style>
  .sr-dev {
    display: grid;
    gap: 10px;
    margin-bottom: 14px;
  }
  .sr-dev p {
    margin: 0;
  }
  .sr-check {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    cursor: pointer;
  }
</style>
