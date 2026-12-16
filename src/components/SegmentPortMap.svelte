<script lang="ts">
  import { tr } from '../lib/i18n';
  // Switch ports for segments: a picker for one segment, or the matrix of every VLAN × port.
  import type { PortMode, Segment } from '../lib/segmentsModel';
  import type { SwitchInventory } from '../lib/vlanAdapters';
  import type { PortLinkState } from '../lib/segments';
  import SegmentPortPicker from './portMap/SegmentPortPicker.svelte';
  import SegmentPortMatrix from './portMap/SegmentPortMatrix.svelte';

  interface Props {
    mode?: 'matrix' | 'picker';
    inventory: SwitchInventory;
    segments: Segment[];
    portStates: Record<string, PortLinkState>;
    selectedPorts?: Record<string, PortMode>;
    editingSlug?: string;
    mgmtVlanId?: number | null;
    mgmtUntaggedPorts?: string[];
    onChangePort?: (port: string, mode: PortMode) => void;
  }

  let {
    mode = 'matrix',
    inventory,
    segments,
    portStates,
    selectedPorts = {},
    editingSlug = '',
    mgmtVlanId = null,
    mgmtUntaggedPorts = [],
    onChangePort
  }: Props = $props();

  function setPort(port: string, next: PortMode) {
    onChangePort?.(port, next);
  }
</script>

{#if inventory.model === 'none' || !inventory.lanPorts.length}
  <div class="pm-empty">
    {tr('segmentPortMap.hardwareSwitchVlanPortsWere', 'Hardware switch VLAN ports were not detected on this device. Segments will use Wi-Fi SSIDs only.')}
  </div>
{:else if mode === 'picker'}
  <SegmentPortPicker
    {inventory}
    {segments}
    {portStates}
    {selectedPorts}
    {editingSlug}
    {mgmtVlanId}
    {mgmtUntaggedPorts}
    {setPort}
  />
{:else}
  <SegmentPortMatrix {inventory} {segments} {portStates} {mgmtVlanId} />
{/if}

<style>
  .pm-empty {
    padding: 12px 14px;
    border-radius: 10px;
    border: 1px dashed var(--line);
    color: var(--ink-dim);
    font-size: 14px;
  }
  /* Link dot shared by the picker cards and the matrix header. */
  :global(.pm-wrap .pm-dot),
  :global(.pm-matrix-wrap .pm-dot) {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--line);
    display: inline-block;
  }
  :global(.pm-wrap .pm-dot.up),
  :global(.pm-matrix-wrap .pm-dot.up) {
    background: var(--dot-good);
    box-shadow:
      0 0 0 2px color-mix(in srgb, var(--dot-good) 24%, transparent),
      0 0 6px color-mix(in srgb, var(--dot-good) 55%, transparent);
  }
</style>
