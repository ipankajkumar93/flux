<script lang="ts">
  // Snapshots kept off this router (U-SNAP-MORE): restore from a file, a USB drive or another mesh
  // router. Every source ends in the same preview + stage dialog (SnapshotImport).
  import { tr } from '../../lib/i18n';
  import type { ImportedSnapshot } from '../../lib/snapshotCopies';
  import SnapshotFileImport from './SnapshotFileImport.svelte';
  import SnapshotUsb from './SnapshotUsb.svelte';
  import SnapshotPeers from './SnapshotPeers.svelte';
  import SnapshotImport from './SnapshotImport.svelte';
  import SnapshotSource from './SnapshotSource.svelte';

  let { latestId, readOnly }: { latestId: string; readOnly: boolean } = $props();

  const uid = $props.id();
  let source = $state<ImportedSnapshot | null>(null);
  let origin = $state('');

  function onRead(s: ImportedSnapshot, from: string) {
    origin = from;
    source = s;
  }
</script>

<section class="scw" aria-labelledby="{uid}-h">
  <h3 id="{uid}-h">{tr('firmware.offRouterTitle2', 'Copies outside this router')}</h3>
  <p class="hint">
    {tr('firmware.offRouterHint2', 'Restore from any of them. You see what changes before anything is staged.')}
  </p>
  <div class="scw-list">
    {#if !readOnly}
      <SnapshotSource
        icon="i-paste"
        title={tr('firmware.fileTitle', 'Downloaded file')}
        status={tr('firmware.fileStatus', 'A snapshot you saved on this device')}
      >
        {#snippet action()}<SnapshotFileImport disabled={false} {onRead} />{/snippet}
      </SnapshotSource>
    {/if}
    <SnapshotUsb {latestId} {readOnly} {onRead} />
    <SnapshotPeers {readOnly} {onRead} />
  </div>
</section>

<SnapshotImport {source} {origin} onDone={() => (source = null)} />

<style>
  .scw {
    margin-top: 22px;
  }
  h3 {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
  }
  .scw > .hint {
    margin: 3px 0 10px;
  }
  .scw-list {
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }
  .scw-list > :global(* + *) {
    border-top: 1px solid var(--line-soft);
  }
  .scw :global(.sc-sec .hint) {
    margin: 0;
  }
  .scw :global(.sc-err) {
    margin: 0;
    color: var(--crit-text);
    font-size: 13px;
  }
  .scw :global(.sc-row) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 10px;
  }
  .scw :global(.sc-row label) {
    font-weight: 600;
  }
  .scw :global(.sc-row input),
  .scw :global(.sc-row select) {
    flex: 1 1 180px;
    max-width: 280px;
  }
  .scw :global(.sc-acts) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
  }
  .scw :global(.sc-auto) {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    cursor: pointer;
  }
  .scw :global(.sc-list) {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .scw :global(.sc-list li) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px 10px;
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
