<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Read-only overview: one row per VLAN, one column per LAN port (Direct / Trunk / —).
  import type { Segment } from '../../lib/segmentsModel';
  import type { SwitchInventory } from '../../lib/vlanAdapters';
  import type { PortLinkState } from '../../lib/segments';
  import { matrixRowLabel, portLabel } from '../../lib/segmentPortMapView';

  interface Props {
    inventory: SwitchInventory;
    segments: Segment[];
    portStates: Record<string, PortLinkState>;
    mgmtVlanId: number | null;
  }
  let { inventory, segments, portStates, mgmtVlanId }: Props = $props();
</script>

<div class="pm-matrix-wrap">
  <table class="pm-table">
    <thead>
      <tr>
        <th>{tr('segmentPortMatrix.networkVlan', 'Network / VLAN')}</th>
        {#each inventory.lanPorts as p, i (i)}
          <th>
            <div class="pm-th">
              <span class="pm-dot" class:up={portStates[p]?.link}></span>
              <span>{portLabel(inventory.model, p)}</span>
            </div>
          </th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each inventory.vlanRows as row, ri (ri)}
        <tr>
          <td class="pm-row-lbl">
            <strong>{matrixRowLabel(segments, row, mgmtVlanId)}</strong>
            <span class="pm-vlan-tag">VLAN {row.vlan}</span>
          </td>
          {#each inventory.lanPorts as p, i (i)}
            {@const m = row.ports[p] ?? 'off'}
            <td class="pm-cell">
              {#if m === 'untagged'}
                <span class="pm-pill direct">{tr('segmentPortMatrix.direct', 'Direct')}</span>
              {:else if m === 'tagged'}
                <span class="pm-pill trunk">{tr('segmentPortMatrix.trunk', 'Trunk')}</span>
              {:else}
                <span class="pm-dash">—</span>
              {/if}
            </td>
          {/each}
        </tr>
      {/each}
      {#if !inventory.vlanRows.length}
        <tr>
          <td colspan={inventory.lanPorts.length + 1} class="pm-row-lbl muted">
            {tr('segmentPortMatrix.mainLanFlatBridge', 'Main LAN · flat bridge ({v})', { v: inventory.mainLanPorts.join(', ') })}
          </td>
        </tr>
      {/if}
    </tbody>
  </table>
</div>

<style>
  .pm-matrix-wrap {
    overflow-x: auto;
  }
  .pm-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 13.5px;
  }
  .pm-table th,
  .pm-table td {
    padding: 8px 10px;
    border-bottom: 1px solid var(--line-soft);
    text-align: center;
  }
  .pm-table th:first-child,
  .pm-row-lbl {
    text-align: left;
  }
  /* Phones: keep the network-name column readable and let the port columns scroll sideways
     (inside .pm-matrix-wrap) instead of squeezing the name to one word per line. */
  .pm-row-lbl {
    min-width: 150px;
  }
  @media (max-width: 520px) {
    .pm-table {
      width: max-content;
      min-width: 100%;
    }
    .pm-row-lbl {
      position: sticky;
      left: 0;
      background: var(--panel);
      z-index: 1;
    }
  }
  .pm-th {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
  }
  /* Keep the <td> a real table cell (display:flex on it broke the column width on phones). */
  .pm-row-lbl > * + * {
    margin-left: 8px;
  }
  .pm-row-lbl .pm-vlan-tag {
    display: inline-block;
    white-space: nowrap;
  }
  .pm-vlan-tag {
    font-size: 12px;
    padding: 1px 6px;
    border-radius: 6px;
    background: var(--panel-2);
    border: 1px solid var(--line);
    color: var(--ink-dim);
  }
  .pm-pill {
    display: inline-block;
    font-size: 12px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
  }
  .pm-pill.direct {
    background: color-mix(in srgb, var(--good) 16%, transparent);
    color: var(--good-text);
  }
  .pm-pill.trunk {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: var(--accent);
  }
  .pm-dash {
    color: var(--muted);
  }
</style>
