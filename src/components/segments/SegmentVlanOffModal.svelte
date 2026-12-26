<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Confirms going back from VLAN mode to a flat bridge.
  import type { SegmentsSnapshot } from '../../lib/segments';
  import Modal from '../Modal.svelte';

  interface Props {
    open: boolean;
    inventory: SegmentsSnapshot['inventory'] | null;
    busy: boolean;
    onConfirm: () => void;
    onCancel: () => void;
  }
  let { open, inventory, busy, onConfirm, onCancel }: Props = $props();
</script>

<Modal
  {open}
  title={tr('segments.disableVlanModeOn', 'Disable VLAN Mode on {v}', { v: inventory?.bridgeDevice ?? 'br-lan' })}
  confirmLabel={tr('segments.disableWith60sRollback', 'Disable with 60s Rollback')}
  danger
  {busy}
  {onConfirm}
  {onCancel}
>
  {#if inventory}
    <div class="seg-del-body">
      <p class="u-m-0">
        {tr('segments.yourRouterCurrentlyHas', 'Your router currently has')} <code>{inventory.mainLanIface}</code>
        {tr('segments.setTo', 'set to')}
        <code>{inventory.mainLanDevice}</code>
        {#if inventory.vlanRows.length}
          {tr('segments.andSwitchSection', 'and switch section')}
          <code>
            {inventory.vlanRows.map((r) => `${r.sectionId} (VLAN ${r.vlan})`).join(', ')}
          </code>
        {/if}.
      </p>
      <p class="muted u-m-0">
        {tr('segments.disablingVlanModeSwitches', 'Disabling VLAN mode switches')} <code>{inventory.mainLanIface}</code>
        {tr('segments.backToFlat', 'back to flat')}
        <code>{inventory.bridgeDevice}</code>
        {tr('segments.withA60SecondAuto', 'with a 60-second auto-rollback guard.')}
      </p>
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
</style>
