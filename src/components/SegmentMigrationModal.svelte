<script lang="ts">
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
      toast.error(errorText(e, 'Failed to enable VLAN mode.'));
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
  title="Enable VLAN Mode on {inventory.bridgeDevice}"
  confirmLabel="Enable with 60s Rollback"
  cancelLabel="Cancel"
  {busy}
  onConfirm={() => { void handleConfirm(); }}
  onCancel={handleCancel}
>
  <div class="seg-mig">
    <p class="seg-mig-lead">
      {#if inventory.mainLanDevice === `${inventory.bridgeDevice}.1`}
        Your main network (<strong>{inventory.mainLanIface}</strong>) is already set to
        <code>{inventory.mainLanDevice}</code>, but no <code>bridge-vlan</code> section exists yet.
        Creating <strong>VLAN 1</strong> finishes enabling VLAN filtering on your switch ports.
      {:else}
        Your main network (<strong>{inventory.mainLanIface}</strong>) is currently un-tagged on
        <code>{inventory.mainLanDevice}</code>. Before assigning physical ports to separate networks,
        the router needs to enable VLAN filtering and move your main network onto <strong>VLAN 1</strong>.
      {/if}
    </p>

    <div class="ro-box">
      <div class="ro-row">
        <span class="ro-tag">Switch VLAN</span>
        <span class="ro-val">Creates <code>lan_vlan_1</code> (VLAN 1) keeping ports <b>{inventory.mainLanPorts.join(', ') || 'none'}</b> untagged</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">LAN Device</span>
        <span class="ro-val">Switches <code>{inventory.mainLanIface}</code> to <code>{inventory.bridgeDevice}.1</code></span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">Continuity</span>
        <span class="ro-val">Wi-Fi and wired devices stay connected on your main network</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">Safety</span>
        <span class="ro-val">60-second auto-rollback automatically reverts if contact is lost</span>
      </div>
    </div>

    <button type="button" class="link-btn" onclick={() => showTech = !showTech}>
      {showTech ? 'Hide' : 'Show'} Technical Details ({previewLines.length} planned change{previewLines.length === 1 ? '' : 's'})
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
