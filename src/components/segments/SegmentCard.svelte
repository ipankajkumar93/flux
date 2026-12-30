<script lang="ts">
  import Icon from '../Icon.svelte';
  import PrivateNumbers from '../PrivateNumbers.svelte';
  import { tr } from '../../lib/i18n';
  // One network segment: VLAN / internet / policy pills, repair notice, subnet, Wi-Fi, ports and devices.
  import type { ConnectedHost } from '../../lib/segments';
  import type { Segment } from '../../lib/segmentsModel';
  import { assignedPortTags, dhcpText, policySummary } from '../../lib/segmentsView';
  import { session } from '../../lib/stores';
  import { maskToPrefix } from '../../lib/validate';
  import Notice from '../Notice.svelte';

  interface Props {
    seg: Segment;
    hosts: ConnectedHost[];
    repairingSlug: string;
    onEdit: () => void;
    onDelete: () => void;
    onRepair: () => void;
  }
  let { seg, hosts, repairingSlug, onEdit, onDelete, onRepair }: Props = $props();

  let expanded = $state(false);
  const ports = $derived(assignedPortTags(seg));
</script>

<div class="panel">
  <div class="panel-h seg-card-h">
    <div class="seg-title-wrap">
      <h2>{seg.name}</h2>
      <div class="seg-pills">
        {#if seg.vlanId !== null}
          <span class="seg-pill vlan">VLAN {seg.vlanId}</span>
        {:else}
          <span class="seg-pill">{tr('segmentCard.wiFiOnly', 'Wi-Fi Only')}</span>
        {/if}
        <span class="seg-pill" class:good={seg.internetAccess} class:warn={!seg.internetAccess}>
          {seg.internetAccess ? tr('common.internet', 'Internet') : tr('segmentCard.localOnly', 'Local Only')}
        </span>
        <span class="seg-pill">{policySummary(seg)}</span>
      </div>
    </div>
    {#if !$session.readOnly}
      <div class="seg-card-actions">
        <button type="button" class="btn sm" onclick={onEdit}><Icon name="i-edit" size={14} /> {tr('common.edit', 'Edit')}</button>
        <button type="button" class="btn sm danger" onclick={onDelete}><Icon name="i-trash" size={14} /> {tr('common.delete', 'Delete')}</button>
      </div>
    {/if}
  </div>

  {#if seg.needsRepair}
    <div class="seg-repair"><Notice tone="crit" role="alert">
      <b>{tr('segmentCard.notWorking', 'Not working:')}</b> {seg.needsRepair}
      {#snippet action()}
        {#if !$session.readOnly}
          <button type="button" class="btn sm" disabled={repairingSlug !== ''} onclick={onRepair}>
            {repairingSlug === seg.slug ? tr('segmentCard.repairing', 'Repairing…') : tr('segmentCard.repair', 'Repair')}
          </button>
        {/if}
      {/snippet}
    </Notice></div>
  {/if}

  <div class="panel-b seg-card-b">
    <div class="seg-meta-grid">
      <div class="seg-meta-box">
        <span class="seg-k">{tr('common.subnet', 'Subnet')}</span>
        <span class="mono">{seg.gatewayIp}/{maskToPrefix(seg.netmask)}</span>
        <small class="muted">{dhcpText(seg)}</small>
      </div>

      <div class="seg-meta-box">
        <span class="seg-k">{tr('common.wiFi', 'Wi-Fi')}</span>
        {#if seg.ssids.length}
          <div class="seg-chips">
            {#each seg.ssids as w, i (i)}
              <span class="chip">{w.ssid}</span>
            {/each}
          </div>
        {:else}
          <span class="muted">{tr('segmentCard.wiredOnly', 'Wired only')}</span>
        {/if}
      </div>

      <div class="seg-meta-box">
        <span class="seg-k">{tr('segmentCard.ports', 'Ports')}</span>
        {#if ports.length}
          <div class="seg-chips">
            {#each ports as pt (pt)}<span class="chip">{pt}</span>{/each}
          </div>
        {:else}
          <span class="muted">{tr('segmentCard.none', 'None')}</span>
        {/if}
      </div>

      <div class="seg-meta-box">
        <span class="seg-k">{tr('common.devices', 'Devices')}</span>
        {#if hosts.length}
          <button type="button" class="btn sm u-w-max-content" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
            <PrivateNumbers text={tr('segmentCard.onlineCount', '{count} online', { count: hosts.length })} />
            <span class="chev" class:up={expanded} aria-hidden="true"><Icon name="i-chevron" size={13} /></span>
          </button>
        {:else}
          <span class="muted"><PrivateNumbers text={tr('segmentCard.0Online', '0 online')} /></span>
        {/if}
      </div>
    </div>

    {#if expanded && hosts.length}
      <div class="seg-hosts-list">
        {#each hosts as h, i (i)}
          <div class="seg-host-row">
            <strong>{h.name}</strong>
            <code>{h.ip}</code>
            <span class="muted">{h.mac}</span>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .seg-repair {
    margin: 0 16px 12px;
  }
  .seg-card-h {
    flex-wrap: wrap;
    gap: 10px;
  }
  .seg-title-wrap {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    flex: 1 1 220px; /* narrow phones: the buttons go below instead of over the pills */
  }
  .seg-pills {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }
  .seg-card-actions {
    display: flex;
    gap: 8px;
  }
  .seg-card-b {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .seg-meta-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 12px;
  }
  .seg-meta-box {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13.5px;
  }
  .seg-k {
    font-size: 11.5px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: var(--muted);
    font-weight: 700;
  }
  .seg-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .chev {
    display: inline-flex;
    transition: transform 0.15s;
  }
  .chev.up {
    transform: rotate(180deg);
  }
  .seg-hosts-list {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 6px;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--panel-2);
    border: 1px solid var(--line);
    font-size: 12px;
  }
  .seg-host-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
</style>
