<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Confirm deleting a segment: what it is, how many devices drop, and which UCI sections go.
  import type { SegmentsSnapshot } from '../../lib/segments';
  import { collectOwnedSections, type Segment } from '../../lib/segmentsModel';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';

  interface Props {
    target: Segment | null;
    snap: SegmentsSnapshot | null;
    busy: boolean;
    onConfirm: () => void;
    onCancel: () => void;
  }
  let { target, snap, busy, onConfirm, onCancel }: Props = $props();
</script>

<Modal
  open={target !== null}
  title={tr('segmentDeleteModal.deleteNetworkSegment', 'Delete Network Segment?')}
  confirmLabel={tr('segmentDeleteModal.deleteApply60sRollback', 'Delete & Apply (60s Rollback)')}
  danger
  {busy}
  {onConfirm}
  {onCancel}
>
  {#if target && snap}
    {@const owned = collectOwnedSections(target.slug, snap.uci)}
    {@const hostCount = (snap.devicesBySeg[target.slug] ?? []).length}
    <div class="seg-del-body">
      <p style="margin:0">
        {tr('common.remove', 'Remove')} <strong>{target.name}</strong>
        ({target.vlanId !== null ? `VLAN ${target.vlanId}, ` : ''}{target.gatewayIp})?
      </p>
      {#if hostCount > 0}
        <div class="top-banner banner-warn" style="margin:0">
          <Icon name="i-warn" size={17} />
          <span><strong>{hostCount}</strong> {tr('segmentDeleteModal.connectedDeviceWillDisconnect', 'connected device{v} will disconnect.', { v: hostCount === 1 ? '' : 's' })}</span>
        </div>
      {/if}
      <div class="seg-del-secs">
        <div class="muted">{tr('segmentDeleteModal.sectionsRemoved', 'Sections removed:')}</div>
        <ul>
          {#each Object.entries(owned) as [cfg, ids] (cfg)}
            {#if ids.length}
              <li><code>{cfg}</code>: {ids.join(', ')}</li>
            {/if}
          {/each}
        </ul>
      </div>
    </div>
  {/if}
</Modal>

<style>
  .seg-del-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    font-size: 13px;
  }
  .seg-del-secs ul {
    margin: 4px 0 0;
    padding-left: 18px;
    font-size: 12px;
    color: var(--ink-dim);
  }
</style>
