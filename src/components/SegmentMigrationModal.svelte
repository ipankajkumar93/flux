<script lang="ts">
  import { tr } from '../lib/i18n';
  import { errorText } from '../lib/errors';
  import Modal from './Modal.svelte';
  import { applyWithRollback, discardSegmentStagedChanges, ensureNoOtherStagedChanges, stageUciOps } from '../lib/segments';
  import { buildEnableVlanModeOps, type SwitchInventory } from '../lib/vlanAdapters';
  import { toast } from '../lib/toast';

  interface Props {
    open: boolean;
    inventory: SwitchInventory;
    onDone: () => void;
    onCancel: () => void;
  }

  let { open, inventory, onDone, onCancel }: Props = $props();

  let busy = $state(false);
  let showTech = $state(false);

  /** Format planned UCI operations purely in memory so opening the modal never stages uncommitted router edits. */
  function describeMigrationOps(inv: SwitchInventory): string[] {
    const out: string[] = [];
    for (const o of buildEnableVlanModeOps(inv)) {
      if (o.op === 'add') {
        const sec = o.name || '(new)';
        out.push(`Create ${o.type} "${sec}" in ${o.config}`);
        for (const [k, v] of Object.entries(o.values ?? {})) {
          out.push(`Set ${o.config}.${sec}.${k} = ${Array.isArray(v) ? v.join(' ') : String(v)}`);
        }
      } else if (o.op === 'set') {
        for (const [k, v] of Object.entries(o.values ?? {})) {
          out.push(`Set ${o.config}.${o.section}.${k} = ${Array.isArray(v) ? v.join(' ') : String(v)}`);
        }
      }
    }
    return out;
  }

  let previewLines = $derived(open ? describeMigrationOps(inventory) : []);

  $effect(() => {
    if (!open) showTech = false;
  });

  async function handleConfirm() {
    const ops = buildEnableVlanModeOps(inventory);
    if (!ops.length) {
      toast.info('VLAN mode is already enabled on this switch.');
      onDone();
      return;
    }
    busy = true;
    let staged = false;
    try {
      await ensureNoOtherStagedChanges();
      staged = true;
      await stageUciOps(ops);
      await applyWithRollback('Enable VLAN mode', 60, {
        onKeep: () => onDone(),
        onRevert: () => {
          toast.warn('VLAN mode change reverted automatically to keep router reachable.');
          onDone();
        }
      });
      toast.info('VLAN mode applied — confirming connectivity…');
      onDone();
    } catch (e) {
      if (staged) await discardSegmentStagedChanges();
      toast.error(errorText(e, tr('segmentMigrationModal.failedToEnableVlanMode', 'Failed to enable VLAN mode.')));
    } finally {
      busy = false;
    }
  }

  function handleCancel() {
    onCancel();
  }
</script>

<Modal
  {open}
  title={tr('segmentMigrationModal.enableVlanModeOn', 'Enable VLAN Mode on {bridgeDevice}', { bridgeDevice: inventory.bridgeDevice })}
  confirmLabel={tr('segmentMigrationModal.enableWith60sRollback', 'Enable with 60s Rollback')}
  cancelLabel={tr('common.cancel', 'Cancel')}
  {busy}
  onConfirm={() => { void handleConfirm(); }}
  onCancel={handleCancel}
>
  <div class="seg-mig">
    <p class="seg-mig-lead">
      {#if inventory.mainLanDevice === `${inventory.bridgeDevice}.1`}
        {tr('segmentMigrationModal.yourMainNetwork', 'Your main network (')}<strong>{inventory.mainLanIface}</strong>{tr('segmentMigrationModal.isAlreadySetTo', ') is already set to')}
        <code>{inventory.mainLanDevice}</code>{tr('segmentMigrationModal.butNo', ', but no')} <code>bridge-vlan</code> {tr('segmentMigrationModal.sectionExistsYetCreating', 'section exists yet. Creating')} <strong>{tr('segmentMigrationModal.vlan1', 'VLAN 1')}</strong> {tr('segmentMigrationModal.finishesEnablingVlanFilteringOn', 'finishes enabling VLAN filtering on your switch ports.')}
      {:else}
        {tr('segmentMigrationModal.yourMainNetwork', 'Your main network (')}<strong>{inventory.mainLanIface}</strong>{tr('segmentMigrationModal.isCurrentlyUnTaggedOn', ') is currently un-tagged on')}
        <code>{inventory.mainLanDevice}</code>{tr('segmentMigrationModal.beforeAssigningPhysicalPortsTo', '. Before assigning physical ports to separate networks, the router needs to enable VLAN filtering and move your main network onto')} <strong>{tr('segmentMigrationModal.vlan1', 'VLAN 1')}</strong>.
      {/if}
    </p>

    <div class="ro-box">
      <div class="ro-row">
        <span class="ro-tag">{tr('segmentMigrationModal.switchVlan', 'Switch VLAN')}</span>
        <span class="ro-val">{tr('segmentMigrationModal.creates', 'Creates')} <code>lan_vlan_1</code> {tr('segmentMigrationModal.vlan1KeepingPorts', '(VLAN 1) keeping ports')} <b>{inventory.mainLanPorts.join(', ') || tr('common.none', 'none')}</b> {tr('segmentMigrationModal.untagged', 'untagged')}</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">{tr('segmentMigrationModal.lanDevice', 'LAN Device')}</span>
        <span class="ro-val">{tr('segmentMigrationModal.switches', 'Switches')} <code>{inventory.mainLanIface}</code> {tr('common.to', 'to')} <code>{inventory.bridgeDevice}.1</code></span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">{tr('segmentMigrationModal.continuity', 'Continuity')}</span>
        <span class="ro-val">{tr('segmentMigrationModal.wiFiAndWiredDevices', 'Wi-Fi and wired devices stay connected on your main network')}</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">{tr('segmentMigrationModal.safety', 'Safety')}</span>
        <span class="ro-val">{tr('segmentMigrationModal.60SecondAutoRollbackAutomatically', '60-second auto-rollback automatically reverts if contact is lost')}</span>
      </div>
    </div>

    <button type="button" class="link-btn" onclick={() => showTech = !showTech}>
      {tr('segmentMigrationModal.technicalDetailsPlannedChange', '{v} Technical Details ({count} planned change{v2})', { v: showTech ? 'Hide' : 'Show', count: previewLines.length, v2: previewLines.length === 1 ? '' : 's' })}
    </button>

    {#if showTech}
      <div class="seg-diff">
        {#each previewLines as d, ki (ki)}
          <div class="seg-diff-row"><code>{d}</code></div>
        {/each}
      </div>
    {/if}
  </div>
</Modal>

<style>
  .seg-mig { display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
  .seg-mig-lead { margin: 0; color: var(--ink); line-height: 1.45; }
  .link-btn {
    align-self: flex-start;
    background: none;
    border: none;
    padding: 0;
    color: var(--accent);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    text-decoration: underline;
  }
  .seg-diff {
    max-height: 180px;
    overflow: auto;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--panel-2);
    border: 1px solid var(--line);
    font-size: 11.5px;
  }
  .seg-diff-row { padding: 2px 0; color: var(--ink-dim); word-break: break-all; }
</style>
