<script lang="ts">
  import Help from './Help.svelte';
  import { segVlanSection, type PortMode, type Segment } from '../lib/segmentsModel';
  import type { SwitchInventory } from '../lib/vlanAdapters';
  import type { PortLinkState } from '../lib/segments';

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

  let quickTrunkPort = $state('');

  $effect(() => {
    if (!quickTrunkPort && inventory.lanPorts.length) {
      quickTrunkPort = inventory.lanPorts[inventory.lanPorts.length - 1]!; // length checked in the condition
    }
  });

  function portLabel(p: string): string {
    return inventory.model === 'swconfig' ? `Port ${p}` : p.toUpperCase();
  }

  function currentUntaggedOwner(port: string): { label: string; isMgmt: boolean; vlan: number } | null {
    const mySection = editingSlug ? segVlanSection(editingSlug) : '';
    const row = inventory.vlanRows.find((r) => r.sectionId !== mySection && r.ports[port] === 'untagged');
    if (!row) return null;
    const isMgmt = mgmtVlanId !== null && row.vlan === mgmtVlanId;
    const seg = segments.find((s) => s.vlanId === row.vlan);
    return {
      vlan: row.vlan,
      isMgmt,
      label: isMgmt ? `Main network (VLAN ${row.vlan})` : seg ? `${seg.name} (VLAN ${row.vlan})` : `VLAN ${row.vlan}`
    };
  }

  function isLastMgmtPort(port: string): boolean {
    if (!mgmtUntaggedPorts.includes(port)) return false;
    // Count how many mgmt untagged ports are NOT currently claimed as untagged in selectedPorts
    const remaining = mgmtUntaggedPorts.filter((p) => p === port || selectedPorts[p] !== 'untagged');
    return remaining.length <= 1 && mgmtUntaggedPorts.length === 1;
  }

  function setPort(port: string, next: PortMode) {
    onChangePort?.(port, next);
  }
</script>

{#if inventory.model === 'none' || !inventory.lanPorts.length}
  <div class="pm-empty">
    Hardware switch VLAN ports were not detected on this device. Segments will use Wi-Fi SSIDs only.
  </div>
{:else if mode === 'picker'}
  <div class="pm-wrap">
    <div class="pm-legend">
      <span><strong>Direct devices</strong> = plug a TV, PC, or camera straight into that wall jack (Untagged).</span>
      <span><strong>AP / Switch Trunk</strong> = send this network tagged alongside others to another AP or smart switch (Tagged).</span>
    </div>

    <div class="pm-trunk-bar">
      <div class="pm-trunk-copy">
        <strong>Uplink to another AP or switch?</strong>
        <span class="muted">Pick a port to carry this VLAN as tagged traffic without disconnecting your main LAN.</span>
      </div>
      <div class="pm-trunk-actions">
        <select bind:value={quickTrunkPort} aria-label="Select port to mark as trunk">
          {#each inventory.lanPorts as p}
            <option value={p}>{portLabel(p)}</option>
          {/each}
        </select>
        <button
          type="button"
          class="btn sm"
          disabled={!quickTrunkPort}
          onclick={() => quickTrunkPort && setPort(quickTrunkPort, 'tagged')}
        >
          Make Trunk Port
        </button>
      </div>
    </div>

    <div class="pm-grid">
      {#each inventory.lanPorts as p}
        {@const st = portStates[p]}
        {@const cur = selectedPorts[p] ?? 'off'}
        {@const owner = currentUntaggedOwner(p)}
        {@const blockedMgmt = isLastMgmtPort(p)}
        <div class="pm-port" class:active={cur !== 'off'}>
          <div class="pm-port-head">
            <div class="pm-port-name">
              <span class="pm-dot" class:up={st?.link}></span>
              <span>{portLabel(p)}</span>
              {#if st?.link && st?.speed}
                <span class="pm-spd">{st.speed}</span>
              {/if}
            </div>
            {#if cur === 'untagged'}
              <span class="pm-badge good">Untagged</span>
            {:else if cur === 'tagged'}
              <span class="pm-badge accent">Trunk (Tagged)</span>
            {:else}
              <span class="pm-badge">Not assigned</span>
            {/if}
          </div>

          <div class="pm-owner">
            {#if owner}
              Currently direct: <strong>{owner.label}</strong>
              {#if owner.isMgmt && blockedMgmt}
                <Help text="You are managing the router through this network and it is the only direct port left. Keep at least one main port untagged to avoid locking yourself out." />
              {/if}
            {:else}
              No direct network assigned
            {/if}
          </div>

          <div class="pm-segbtns" role="group" aria-label="Assign mode for {portLabel(p)}">
            <button
              type="button"
              class="pm-opt"
              class:on={cur === 'off'}
              onclick={() => setPort(p, 'off')}
            >Off</button>
            <button
              type="button"
              class="pm-opt"
              class:on={cur === 'untagged'}
              disabled={(owner !== null && !owner.isMgmt) || blockedMgmt}
              title={blockedMgmt ? 'Last direct port on your management network' : owner && !owner.isMgmt ? `Already used by ${owner.label}` : 'Untagged direct port'}
              onclick={() => setPort(p, 'untagged')}
            >Direct</button>
            <button
              type="button"
              class="pm-opt"
              class:on={cur === 'tagged'}
              onclick={() => setPort(p, 'tagged')}
            >Trunk</button>
          </div>
        </div>
      {/each}
    </div>
  </div>
{:else}
  <!-- Matrix Overview Mode -->
  <div class="pm-matrix-wrap">
    <table class="pm-table">
      <thead>
        <tr>
          <th>Network / VLAN</th>
          {#each inventory.lanPorts as p}
            {@const st = portStates[p]}
            <th>
              <div class="pm-th">
                <span class="pm-dot" class:up={st?.link}></span>
                <span>{portLabel(p)}</span>
              </div>
            </th>
          {/each}
        </tr>
      </thead>
      <tbody>
        {#each inventory.vlanRows as row}
          {@const seg = segments.find((s) => s.vlanId === row.vlan)}
          {@const isMgmt = mgmtVlanId !== null && row.vlan === mgmtVlanId}
          <tr>
            <td class="pm-row-lbl">
              <strong>{seg ? seg.name : isMgmt ? 'Main LAN' : row.sectionId}</strong>
              <span class="pm-vlan-tag">VLAN {row.vlan}</span>
            </td>
            {#each inventory.lanPorts as p}
              {@const m = row.ports[p] ?? 'off'}
              <td class="pm-cell">
                {#if m === 'untagged'}
                  <span class="pm-pill direct">Direct</span>
                {:else if m === 'tagged'}
                  <span class="pm-pill trunk">Trunk</span>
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
              Main LAN · flat bridge ({inventory.mainLanPorts.join(', ')})
            </td>
          </tr>
        {/if}
      </tbody>
    </table>
  </div>
{/if}

<style>
  .pm-empty {
    padding: 12px 14px;
    border-radius: 10px;
    border: 1px dashed var(--line);
    color: var(--ink-dim);
    font-size: 14px;
  }
  .pm-wrap { display: flex; flex-direction: column; gap: 12px; }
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
  .pm-trunk-copy { display: flex; flex-direction: column; gap: 2px; font-size: 13.5px; }
  .pm-trunk-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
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
  .pm-port.active { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
  .pm-port-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .pm-port-name { display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: 14px; }
  .pm-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--line); display: inline-block; }
  .pm-dot.up { background: var(--dot-good); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dot-good) 24%, transparent), 0 0 6px color-mix(in srgb, var(--dot-good) 55%, transparent); }
  .pm-spd { font-size: 12px; color: var(--muted); font-weight: 500; }
  .pm-badge {
    font-size: 12px;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--line);
    color: var(--muted);
  }
  .pm-badge.good { color: var(--good); border-color: color-mix(in srgb, var(--good) 45%, var(--line)); }
  .pm-badge.accent { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
  .pm-owner { font-size: 12.5px; color: var(--ink-dim); min-height: 18px; display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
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
  .pm-opt:not(.on):not(:disabled):hover { background: var(--hover-bg); color: var(--hover-ink); }
  .pm-opt.on { background: var(--accent); color: var(--on-accent); }
  .pm-opt:disabled { opacity: 0.4; cursor: not-allowed; }

  .pm-matrix-wrap { overflow-x: auto; }
  .pm-table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  .pm-table th, .pm-table td {
    padding: 8px 10px;
    border-bottom: 1px solid var(--line-soft);
    text-align: center;
  }
  .pm-table th:first-child, .pm-row-lbl { text-align: left; }
  /* Phones: keep the network-name column readable and let the port columns scroll sideways
     (inside .pm-matrix-wrap) instead of squeezing the name to one word per line. */
  .pm-row-lbl { min-width: 150px; }
  @media (max-width: 520px) {
    .pm-table { width: max-content; min-width: 100%; }
    .pm-row-lbl { position: sticky; left: 0; background: var(--panel); z-index: 1; }
  }
  .pm-th { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }
  /* Keep the <td> a real table cell (display:flex on it broke the column width on phones). */
  .pm-row-lbl > * + * { margin-left: 8px; }
  .pm-row-lbl .pm-vlan-tag { display: inline-block; white-space: nowrap; }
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
  .pm-pill.direct { background: color-mix(in srgb, var(--good) 16%, transparent); color: var(--good); }
  .pm-pill.trunk { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--accent); }
  .pm-dash { color: var(--muted); }
</style>
