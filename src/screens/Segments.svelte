<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import SegmentMigrationModal from '../components/SegmentMigrationModal.svelte';
  import SegmentWizard from '../components/SegmentWizard.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import SegmentQuickTemplates from '../components/segments/SegmentQuickTemplates.svelte';
  import SegmentCard from '../components/segments/SegmentCard.svelte';
  import SegmentDeleteModal from '../components/segments/SegmentDeleteModal.svelte';
  import SegmentPortsPanel from '../components/segments/SegmentPortsPanel.svelte';
  import SegmentVlanOffModal from '../components/segments/SegmentVlanOffModal.svelte';
  import { discardSegmentStagedChanges, loadSegmentsSnapshot, type SegmentsSnapshot } from '../lib/segments';
  import type { Segment, SegmentPreset } from '../lib/segmentsModel';
  import { buildDisableVlanModeOps, findOrphanPorts } from '../lib/vlanAdapters';
  import { deleteSegment, disableVlanMode, repairSegment, returnOrphanPorts } from '../lib/segmentsRun';
  import { SEGMENTS_LUCI_ROWS } from '../lib/segmentsView';
  import { session } from '../lib/stores';
  import Notice from '../components/Notice.svelte';

  let snap = $state<SegmentsSnapshot | null>(null);
  let loading = $state(true);
  let err = $state('');

  let wizardOpen = $state(false);
  let editingSeg = $state<Segment | null>(null);
  let initialPreset = $state<SegmentPreset>('iot');

  let migrateOpen = $state(false);
  let disableVlanOpen = $state(false);
  let disableVlanBusy = $state(false);
  let deleteTarget = $state<Segment | null>(null);
  let deleteBusy = $state(false);

  let canDisableVlanMode = $derived(
    Boolean(snap && !snap.segments.length && buildDisableVlanModeOps(snap.inventory).length > 0)
  );

  async function refresh() {
    loading = true;
    err = '';
    try {
      snap = await loadSegmentsSnapshot();
    } catch (e) {
      err = (e instanceof Error && e.message) || 'Could not load network segments.';
    } finally {
      loading = false;
    }
  }
  const refreshLater = () => void refresh();

  $effect(() => {
    void refresh();
  });

  function openCreate(preset: SegmentPreset = 'iot') {
    editingSeg = null;
    initialPreset = preset;
    wizardOpen = true;
  }

  function openEdit(seg: Segment) {
    editingSeg = seg;
    wizardOpen = true;
  }

  let repairingSlug = $state('');
  let returningPorts = $state(false);
  const orphanPorts = $derived(snap ? findOrphanPorts(snap.inventory) : []);

  /** Put ports that belong to no network back on the main LAN (rollback-protected). */
  async function doReturnOrphanPorts() {
    if (!snap || returningPorts) return;
    returningPorts = true;
    try {
      await returnOrphanPorts(refreshLater);
    } finally {
      returningPorts = false;
    }
  }

  /** Rewrite a broken segment exactly as it is (fixes invalid zone names / missing bridge). */
  async function doRepairSegment(seg: Segment) {
    if (!snap || repairingSlug) return;
    repairingSlug = seg.slug;
    try {
      await repairSegment(seg, refreshLater);
    } finally {
      repairingSlug = '';
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || !snap) return;
    deleteBusy = true;
    try {
      if (await deleteSegment(deleteTarget, refreshLater)) {
        deleteTarget = null;
        await refresh();
      }
    } finally {
      deleteBusy = false;
    }
  }

  async function confirmDisableVlan() {
    if (!snap) return;
    const inventory = snap.inventory;
    if (!buildDisableVlanModeOps(inventory).length) {
      disableVlanOpen = false;
      return;
    }
    disableVlanBusy = true;
    try {
      if ((await disableVlanMode(inventory, refreshLater)) === 'done') {
        disableVlanOpen = false;
        await refresh();
      }
    } finally {
      disableVlanBusy = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('segments.isolatedWiFiAndWired', 'Isolated Wi-Fi and wired networks with separate IPs, DHCP, and firewall rules.')}</p>
  </div>
  <div class="seg-head-actions">
    {#if snap && snap.inventory.model !== 'none' && !snap.inventory.needsVlanMigration}
      <span class="seg-pill good" title={tr('segments.switchVlanFilteringIsEnabled', 'Switch VLAN filtering is enabled')}>
        {tr('segments.vlanModeActive', 'VLAN Mode: Active{v}', { v: snap.mgmtVlanId ? ` (VLAN ${snap.mgmtVlanId})` : '' })}
      </span>
    {/if}
    <button type="button" class="btn primary" disabled={!snap || $session.readOnly} onclick={() => openCreate('iot')}>
      {tr('segments.newSegment', '+ New Segment')}
    </button>
  </div>
</div>

{#if err}
  <Notice tone="crit" role="alert">
    {err}
    {#snippet action()}
      <button type="button" class="btn sm" onclick={() => void refresh()}>{tr('common.retry', 'Retry')}</button>
    {/snippet}
  </Notice>
{/if}

{#if loading && !snap}
  <div class="panel">
    <div class="panel-b u-grid u-gap-12">
      <div class="skel u-h-40"></div>
      <div class="skel u-h-140"></div>
    </div>
  </div>
{:else if snap}
  {#each snap.warnings as w, i (i)}
    <Notice>{w}</Notice>
  {/each}

  {#if snap.hasStagedVlanMigration}
    <Notice>
      {tr('segments.unappliedVlanModeChangesAre', 'Unapplied VLAN mode changes are staged in UCI')} <code>network</code> {tr('segments.alongsideOtherEdits', 'alongside other edits.')}
      {#snippet action()}
        <button
          type="button"
          class="btn sm"
          onclick={async () => {
            await discardSegmentStagedChanges();
            await refresh();
          }}
        >
          {tr('segments.revertStaged', 'Revert Staged')}
        </button>
      {/snippet}
    </Notice>
  {/if}

  {#if snap.inventory.needsVlanMigration}
    <Notice>
      <b>{tr('segments.switchPortsNeedVlanMode', 'Switch ports need VLAN mode enabled')}</b> {tr('segments.vlan1BeforeAssigningWired', '({bridgeDevice} -> VLAN 1) before assigning wired ports. Wi-Fi segments work immediately.', { bridgeDevice: snap.inventory.bridgeDevice })}
      {#snippet action()}
        <button type="button" class="btn sm" disabled={$session.readOnly} onclick={() => (migrateOpen = true)}>
          {tr('segments.enableVlanMode', 'Enable VLAN Mode')}
        </button>
      {/snippet}
    </Notice>
  {/if}

  <SegmentQuickTemplates {snap} onPick={openCreate} />

  {#if snap.segments.length}
    <div class="seg-cards seg-gap">
      {#each snap.segments as seg (seg.slug)}
        <SegmentCard
          {seg}
          hosts={snap.devicesBySeg[seg.slug] ?? []}
          {repairingSlug}
          onEdit={() => openEdit(seg)}
          onDelete={() => (deleteTarget = seg)}
          onRepair={() => {
            void doRepairSegment(seg);
          }}
        />
      {/each}
    </div>
  {/if}

  {#if snap.inventory.model !== 'none'}
    <SegmentPortsPanel
      {snap}
      {orphanPorts}
      {returningPorts}
      {canDisableVlanMode}
      onReturnPorts={() => void doReturnOrphanPorts()}
      onDisableVlan={() => (disableVlanOpen = true)}
    />
  {/if}

  <LuciMap maxWidth="none" rows={SEGMENTS_LUCI_ROWS} />
{/if}

{#if snap && wizardOpen}
  <SegmentWizard
    open={wizardOpen}
    snapshot={snap}
    editing={editingSeg}
    {initialPreset}
    onSaved={() => {
      wizardOpen = false;
      void refresh();
    }}
    onSettled={refreshLater}
    onClose={() => {
      wizardOpen = false;
    }}
  />
{/if}

{#if snap}
  <SegmentMigrationModal
    open={migrateOpen}
    inventory={snap.inventory}
    onDone={() => {
      migrateOpen = false;
      void refresh();
    }}
    onCancel={() => {
      migrateOpen = false;
    }}
  />
{/if}

<SegmentVlanOffModal
  open={disableVlanOpen}
  inventory={snap?.inventory ?? null}
  busy={disableVlanBusy}
  onConfirm={() => void confirmDisableVlan()}
  onCancel={() => (disableVlanOpen = false)}
/>

<SegmentDeleteModal
  target={deleteTarget}
  {snap}
  busy={deleteBusy}
  onConfirm={() => {
    void confirmDelete();
  }}
  onCancel={() => {
    deleteTarget = null;
  }}
/>

<style>
  .seg-gap {
    margin-bottom: 18px;
  }
  .seg-head-actions {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .seg-cards {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  /* Pills on this page and its cards (src/components/segments/SegmentCard.svelte). */
  :global(.seg-pill) {
    font-size: 12px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--panel-2);
    border: 1px solid var(--line);
    color: var(--ink-dim);
  }
  :global(.seg-pill.vlan) {
    border-color: color-mix(in srgb, var(--accent) 45%, var(--line));
    color: var(--accent-deep);
  }
  :global(:root[data-theme='dark'] .seg-pill.vlan) {
    color: var(--accent-text);
  }
  :global(.seg-pill.good) {
    border-color: color-mix(in srgb, var(--good) 45%, var(--line));
    color: var(--good-text);
  }
  :global(.seg-pill.warn) {
    border-color: color-mix(in srgb, var(--warn) 45%, var(--line));
    color: var(--warn-text);
  }
</style>
