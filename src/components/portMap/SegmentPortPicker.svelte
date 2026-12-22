<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Per-port Off / Direct (untagged) / Trunk (tagged) picker for one segment, with a quick trunk bar.
  import Help from '../Help.svelte';
  import type { PortMode, Segment } from '../../lib/segmentsModel';
  import type { SwitchInventory } from '../../lib/vlanAdapters';
  import type { PortLinkState } from '../../lib/segments';
  import { directDisabled, directTitle, isLastMgmtPort, portLabel, untaggedOwner } from '../../lib/segmentPortMapView';

  interface Props {
    inventory: SwitchInventory;
    segments: Segment[];
    portStates: Record<string, PortLinkState>;
    selectedPorts: Record<string, PortMode>;
    editingSlug: string;
    mgmtVlanId: number | null;
    mgmtUntaggedPorts: string[];
    setPort: (port: string, mode: PortMode) => void;
  }
  let { inventory, segments, portStates, selectedPorts, editingSlug, mgmtVlanId, mgmtUntaggedPorts, setPort }: Props =
    $props();

  let quickTrunkPort = $state('');

  $effect(() => {
    if (!quickTrunkPort && inventory.lanPorts.length) {
      quickTrunkPort = inventory.lanPorts[inventory.lanPorts.length - 1]!; // length checked in the condition
    }
  });
</script>

<div class="pm-wrap">
  <div class="pm-legend">
    <span><strong>{tr('segmentPortPicker.directDevices', 'Direct devices')}</strong> {tr('segmentPortPicker.plugATvPcOr', '= plug a TV, PC, or camera straight into that wall jack (Untagged).')}</span>
    <span>
      <strong>{tr('segmentPortPicker.apSwitchTrunk', 'AP / Switch Trunk')}</strong> {tr('segmentPortPicker.sendThisNetworkTaggedAlongside', '= send this network tagged alongside others to another AP or smart switch (Tagged).')}
    </span>
  </div>

  <div class="pm-trunk-bar">
    <div class="pm-trunk-copy">
      <strong>{tr('segmentPortPicker.uplinkToAnotherApOr', 'Uplink to another AP or switch?')}</strong>
      <span class="muted">{tr('segmentPortPicker.pickAPortToCarry', 'Pick a port to carry this VLAN as tagged traffic without disconnecting your main LAN.')}</span>
    </div>
    <div class="pm-trunk-actions">
      <select bind:value={quickTrunkPort} aria-label={tr('segmentPortPicker.selectPortToMarkAs', 'Select port to mark as trunk')}>
        {#each inventory.lanPorts as p, i (i)}
          <option value={p}>{portLabel(inventory.model, p)}</option>
        {/each}
      </select>
      <button
        type="button"
        class="btn sm"
        disabled={!quickTrunkPort}
        onclick={() => quickTrunkPort && setPort(quickTrunkPort, 'tagged')}
      >
        {tr('segmentPortPicker.makeTrunkPort', 'Make Trunk Port')}
      </button>
    </div>
  </div>

  <div class="pm-grid">
    {#each inventory.lanPorts as p, i (i)}
      {@const st = portStates[p]}
      {@const cur = selectedPorts[p] ?? 'off'}
      {@const owner = untaggedOwner(inventory, segments, p, editingSlug, mgmtVlanId)}
      {@const blockedMgmt = isLastMgmtPort(p, mgmtUntaggedPorts, selectedPorts)}
      {@const label = portLabel(inventory.model, p)}
      <div class="pm-port" class:active={cur !== 'off'}>
        <div class="pm-port-head">
          <div class="pm-port-name">
            <span class="pm-dot" class:up={st?.link}></span>
            <span>{label}</span>
            {#if st?.link && st?.speed}
              <span class="pm-spd">{st.speed}</span>
            {/if}
          </div>
          {#if cur === 'untagged'}
            <span class="pm-badge good">{tr('segmentPortPicker.untagged', 'Untagged')}</span>
          {:else if cur === 'tagged'}
            <span class="pm-badge accent">{tr('segmentPortPicker.trunkTagged', 'Trunk (Tagged)')}</span>
          {:else}
            <span class="pm-badge">{tr('segmentPortPicker.notAssigned', 'Not assigned')}</span>
          {/if}
        </div>

        <div class="pm-owner">
          {#if owner}
            {tr('segmentPortPicker.currentlyDirect', 'Currently direct:')} <strong>{owner.label}</strong>
            {#if owner.isMgmt && blockedMgmt}
              <Help
                text={tr('segmentPortPicker.youAreManagingTheRouter', 'You are managing the router through this network and it is the only direct port left. Keep at least one main port untagged to avoid locking yourself out.')}
              />
            {/if}
          {:else}
            {tr('segmentPortPicker.noDirectNetworkAssigned', 'No direct network assigned')}
          {/if}
        </div>

        <div class="pm-segbtns" role="group" aria-label={tr('segmentPortPicker.assignModeFor', 'Assign mode for {label}', { label })}>
          <button type="button" class="pm-opt" class:on={cur === 'off'} onclick={() => setPort(p, 'off')}>{tr('common.off', 'Off')}</button>
          <button
            type="button"
            class="pm-opt"
            class:on={cur === 'untagged'}
            disabled={directDisabled(owner, blockedMgmt)}
            title={directTitle(owner, blockedMgmt)}
            onclick={() => setPort(p, 'untagged')}
          >
            {tr('segmentPortPicker.direct', 'Direct')}
          </button>
          <button type="button" class="pm-opt" class:on={cur === 'tagged'} onclick={() => setPort(p, 'tagged')}>
            {tr('segmentPortPicker.trunk', 'Trunk')}
          </button>
        </div>
      </div>
    {/each}
  </div>
</div>

<style>
  .pm-wrap {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .pm-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 16px;
    font-size: 13px;
    color: var(--ink-dim);
  }
  .pm-trunk-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--panel-2);
    border: 1px solid var(--line);
  }
  .pm-trunk-copy {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13.5px;
  }
  .pm-trunk-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .pm-trunk-actions select {
    background: var(--panel);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 5px 10px;
    font-size: 13.5px;
    max-width: 100%;
  }
  .pm-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(200px, 100%), 1fr));
    gap: 10px;
  }
  .pm-port {
    padding: 11px 12px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pm-port.active {
    border-color: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent);
  }
  .pm-port-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .pm-port-name {
    display: flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
    font-size: 14px;
  }
  .pm-spd {
    font-size: 12px;
    color: var(--muted);
    font-weight: 500;
  }
  .pm-badge {
    font-size: 12px;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--muted);
  }
  .pm-badge.good {
    color: var(--good-text);
    border-color: color-mix(in srgb, var(--good) 45%, var(--line));
  }
  .pm-badge.accent {
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 45%, var(--line));
  }
  .pm-owner {
    font-size: 12.5px;
    color: var(--ink-dim);
    min-height: 18px;
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }
  .pm-segbtns {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 4px;
    background: var(--panel);
    padding: 3px;
    border-radius: 8px;
    border: 1px solid var(--line);
  }
  .pm-opt {
    border: none;
    background: transparent;
    color: var(--ink-dim);
    padding: 5px 4px;
    border-radius: 6px;
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .pm-opt:not(.on):not(:disabled):hover {
    background: var(--hover-bg);
    color: var(--hover-ink);
  }
  .pm-opt.on {
    background: var(--accent);
    color: var(--on-accent);
  }
  .pm-opt:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
</style>
