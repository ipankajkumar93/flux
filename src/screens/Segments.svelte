<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import SegmentMigrationModal from '../components/SegmentMigrationModal.svelte';
  import SegmentPortMap from '../components/SegmentPortMap.svelte';
  import SegmentWizard from '../components/SegmentWizard.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import SegmentQuickTemplates from '../components/segments/SegmentQuickTemplates.svelte';
  import SegmentCard from '../components/segments/SegmentCard.svelte';
  import SegmentDeleteModal from '../components/segments/SegmentDeleteModal.svelte';
  import { discardSegmentStagedChanges, loadSegmentsSnapshot, type SegmentsSnapshot } from '../lib/segments';
  import type { Segment, SegmentPreset } from '../lib/segmentsModel';
  import { buildDisableVlanModeOps, findOrphanPorts } from '../lib/vlanAdapters';
  import { deleteSegment, disableVlanMode, repairSegment, returnOrphanPorts } from '../lib/segmentsRun';
  import { orphanPortsText, portModeLabel } from '../lib/segmentsView';
  import { session } from '../lib/stores';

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
    <div class="breadcrumb">{$pageMeta.crumb}</div>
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
  <div class="top-banner banner-crit" role="alert">
    <Icon name="i-err" size={18} />
    <span>{err}</span>
    <button type="button" class="btn sm" onclick={() => void refresh()}>{tr('common.retry', 'Retry')}</button>
  </div>
{/if}

{#if loading && !snap}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:12px">
      <div class="skel" style="height:40px"></div>
      <div class="skel" style="height:140px"></div>
    </div>
  </div>
{:else if snap}
  {#each snap.warnings as w, i (i)}
    <div class="top-banner banner-warn">
      <Icon name="i-warn" size={18} />
      <span>{w}</span>
    </div>
  {/each}

  {#if snap.hasStagedVlanMigration}
    <div class="top-banner banner-warn">
      <Icon name="i-warn" size={18} />
      <span>{tr('segments.unappliedVlanModeChangesAre', 'Unapplied VLAN mode changes are staged in UCI')} <code>network</code> {tr('segments.alongsideOtherEdits', 'alongside other edits.')}</span>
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
    </div>
  {/if}

  {#if snap.inventory.needsVlanMigration}
    <div class="top-banner banner-warn">
      <Icon name="i-warn" size={18} />
      <span>
        <b>{tr('segments.switchPortsNeedVlanMode', 'Switch ports need VLAN mode enabled')}</b> {tr('segments.vlan1BeforeAssigningWired', '({bridgeDevice} -> VLAN 1) before assigning wired ports. Wi-Fi segments work immediately.', { bridgeDevice: snap.inventory.bridgeDevice })}
      </span>
      <button type="button" class="btn sm primary" disabled={$session.readOnly} onclick={() => (migrateOpen = true)}>
        {tr('segments.enableVlanMode', 'Enable VLAN Mode')}
      </button>
    </div>
  {/if}

  {#if !snap.segments.length}
    <SegmentQuickTemplates onPick={openCreate} />
  {:else}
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
    <div class="panel">
      <div class="panel-h">
        <h2>{tr('common.physicalPorts', 'Physical Ports')}</h2>
        <div class="seg-port-head-r">
          <span
            class="seg-pill"
            class:good={!snap.inventory.needsVlanMigration}
            class:warn={snap.inventory.needsVlanMigration}
          >
            {portModeLabel(snap.inventory, snap.mgmtVlanId)}
          </span>
          {#if canDisableVlanMode}
            <button type="button" class="btn sm" disabled={$session.readOnly} onclick={() => (disableVlanOpen = true)}>
              {snap.inventory.needsVlanMigration ? `Reset to ${snap.inventory.bridgeDevice}` : tr('segments.disableVlanMode', 'Disable VLAN Mode')}
            </button>
          {/if}
        </div>
      </div>
      <div class="panel-b" style="padding:14px 20px">
        {#if orphanPorts.length}
          <div class="top-banner banner-warn" role="alert" style="margin:0 0 12px;flex-wrap:wrap;gap:10px">
            <span style="flex:1 1 240px">
              <b>{orphanPortsText(orphanPorts)}</b> {tr('segments.devicesPluggedInThereGet', 'Devices plugged in there get no connection.')}
            </span>
            {#if !$session.readOnly}
              <button
                type="button"
                class="btn sm primary"
                disabled={returningPorts}
                onclick={() => {
                  void doReturnOrphanPorts();
                }}
              >
                {returningPorts ? tr('common.applying', 'Applying…') : tr('segments.returnToMainLan', 'Return to Main LAN')}
              </button>
            {/if}
          </div>
        {/if}
        <SegmentPortMap
          mode="matrix"
          inventory={snap.inventory}
          segments={snap.segments}
          portStates={snap.portStates}
          mgmtVlanId={snap.mgmtVlanId}
          mgmtUntaggedPorts={snap.mgmtUntaggedPorts}
        />
      </div>
    </div>
  {/if}

  <LuciMap
    maxWidth="none"
    rows={[
      {
        what: 'Segment bridge VLANs, subnet interfaces & DHCP pools',
        luci: 'Network → Interfaces & Interfaces → Devices → br-lan → Bridge VLAN filtering',
        config: '/etc/config/network · /etc/config/dhcp'
      },
      {
        what: 'Segment Wi-Fi SSIDs & firewall zones / isolation rules',
        luci: 'Network → Wireless & Network → Firewall → General Settings (Zones) / Traffic Rules',
        config: '/etc/config/wireless · /etc/config/firewall'
      }
    ]}
  />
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

<Modal
  open={disableVlanOpen}
  title={tr('segments.disableVlanModeOn', 'Disable VLAN Mode on {v}', { v: snap?.inventory.bridgeDevice ?? 'br-lan' })}
  confirmLabel={tr('segments.disableWith60sRollback', 'Disable with 60s Rollback')}
  danger
  busy={disableVlanBusy}
  onConfirm={() => {
    void confirmDisableVlan();
  }}
  onCancel={() => {
    disableVlanOpen = false;
  }}
>
  {#if snap}
    <div class="seg-del-body">
      <p style="margin:0">
        {tr('segments.yourRouterCurrentlyHas', 'Your router currently has')} <code>{snap.inventory.mainLanIface}</code> {tr('segments.setTo', 'set to')}
        <code>{snap.inventory.mainLanDevice}</code>
        {#if snap.inventory.vlanRows.length}
          {tr('segments.andSwitchSection', 'and switch section')} <code>
            {snap.inventory.vlanRows.map((r) => `${r.sectionId} (VLAN ${r.vlan})`).join(', ')}
          </code>
        {/if}.
      </p>
      <p class="muted" style="margin:0">
        {tr('segments.disablingVlanModeSwitches', 'Disabling VLAN mode switches')} <code>{snap.inventory.mainLanIface}</code> {tr('segments.backToFlat', 'back to flat')}
        <code>{snap.inventory.bridgeDevice}</code> {tr('segments.withA60SecondAuto', 'with a 60-second auto-rollback guard.')}
      </p>
    </div>
  {/if}
</Modal>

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
  .seg-port-head-r {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .seg-cards {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .seg-del-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    font-size: 13px;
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
