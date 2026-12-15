<script lang="ts">
  // Beacons: the routers in this network, their status, and Sync now / Manage / Remove (Leave on an AP).
  import Icon from '../Icon.svelte';
  import AutoRefreshBadge from '../AutoRefreshBadge.svelte';
  import { nodeBadge, nodeKindOf } from '../../lib/fleet';
  import { beaconAuthStates } from '../../lib/beaconSession';
  import { meshSyncState, syncSingleAdoptedBeacon } from '../../lib/meshSync';
  import { go, session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { fleetUpdateState, pendingUpdateSummary } from '../../lib/update';
  import { BEACONS_POLL_MS, nodeStatuses, outOfSync, routerModeLabel, type MeshNode } from '../../lib/beaconsView';

  interface Props {
    visibleRouters: MeshNode[];
    isAgent: boolean;
    meshRole: string;
    gatewayRev: string;
    refreshingNodes: boolean;
    autoPollingNodes: boolean;
    lastBeaconsUpdatedAt: number;
    openManage: (n: MeshNode) => void;
    openRemoveModal: (n: MeshNode) => void;
    load: (forceRefresh?: boolean, silent?: boolean) => Promise<void>;
  }

  let {
    visibleRouters,
    isAgent,
    meshRole,
    gatewayRev,
    refreshingNodes,
    autoPollingNodes,
    lastBeaconsUpdatedAt,
    openManage,
    openRemoveModal,
    load
  }: Props = $props();

  let syncingIp = $state('');
  let updateByIp = $derived(new Map($fleetUpdateState.routers.map((r) => [r.ip, r])));
  // Every input is named here, so the Status column updates whenever any of them changes.
  let statusesByIp = $derived(
    new Map(
      visibleRouters.map((n) => [
        n.ip || n.name || '',
        nodeStatuses(n, {
          isAgent,
          auth: $beaconAuthStates,
          syncing: syncingIp,
          updates: updateByIp,
          gwRev: gatewayRev,
          outIps: $meshSyncState.outOfSyncIps
        })
      ])
    )
  );

  function isOutOfSync(n: MeshNode): boolean {
    return outOfSync(n, gatewayRev, $meshSyncState.outOfSyncIps);
  }

  async function syncRowNow(n: MeshNode) {
    if (!n.ip || syncingIp) return;
    syncingIp = n.ip;
    try {
      const res = await syncSingleAdoptedBeacon(n.ip);
      if (!res.ok) {
        toast(res.error || 'Open Manage to sign in to this beacon first, then click Sync Wi-Fi.', 'info');
        openManage(n);
        return;
      }
      toast(`Synced Wi-Fi to ${n.name || n.ip}`, 'success');
      await load(true);
    } finally {
      syncingIp = '';
    }
  }
</script>

<div class="panel" style="margin-bottom:16px">
  <div class="panel-h">
    <h2>Beacons in network <span class="cnt-pill">{visibleRouters.length}</span></h2>
    <div style="margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      {#if meshRole !== 'standalone'}
        <AutoRefreshBadge
          intervalMs={BEACONS_POLL_MS}
          active={true}
          refreshing={refreshingNodes || autoPollingNodes}
          updatedAt={lastBeaconsUpdatedAt}
        />
      {/if}
      {#if !isAgent && $pendingUpdateSummary.beaconCount > 0 && !$session.readOnly}
        <button class="btn sm primary" type="button" onclick={() => go('hub-system', 'software')}>
          Update Beacons ({$pendingUpdateSummary.beaconCount})
        </button>
      {/if}
      <button class="btn sm" type="button" disabled={refreshingNodes} onclick={() => load(true)}>
        <span class="spin-ic" class:spinning={refreshingNodes}><Icon name="i-refresh" size={14} /></span> Refresh
      </button>
    </div>
  </div>
  {#if !visibleRouters.length}
    <div class="panel-b">
      <p class="hint" style="margin:0">No beacons in network discovered yet.</p>
    </div>
  {:else}
    <div class="tbl-desktop" style="overflow-x:auto">
      <table class="clients">
        <thead>
          <tr><th>Router</th><th>Mode</th><th>Status</th><th>Link</th><th style="text-align:right">Actions</th></tr>
        </thead>
        <tbody>
          {#each visibleRouters as node, i (i)}
            <tr>
              <td>
                <div class="cname">
                  <span class="mi"><Icon name="d-router" size={17} /></span>
                  <span><b>{node.name || node.ip || 'Router'}</b><small class="mono">{node.ip || '—'}</small></span>
                </div>
              </td>
              <td>
                <span class={nodeBadge(nodeKindOf(node.role, node.mode))}>{routerModeLabel(node)}</span>
              </td>
              <td>
                <div class="node-status">
                  {#each statusesByIp.get(node.ip || node.name || '') ?? [] as st (st.label)}<span
                      class="statechip {st.cls}"
                      title={st.title}
                    >
                      {st.label}
                    </span>{/each}
                </div>
              </td>
              <td>
                {#if node.signal != null && node.signal !== ''}
                  <span class="chip" style="margin:0">Wireless ({node.signal} dBm)</span>
                {:else}
                  <span class="chip" style="margin:0">{node.backhaul === 'wireless' ? 'Wireless' : 'Wired'}</span>
                {/if}
              </td>
              <td style="text-align:right">
                <div style="display:inline-flex;gap:8px;align-items:center">
                  {#if !isAgent && isOutOfSync(node) && !$session.readOnly && node.ip}
                    <button
                      class="btn sm primary"
                      type="button"
                      style="min-width:auto;height:30px;padding:0 11px"
                      disabled={syncingIp === node.ip || node.online === false}
                      onclick={() => void syncRowNow(node)}
                    >
                      {syncingIp === node.ip ? 'Syncing…' : 'Sync now'}
                    </button>
                  {/if}
                  {#if !isAgent}
                    <button
                      class="btn sm"
                      type="button"
                      style="min-width:auto;height:30px;padding:0 11px"
                      disabled={$session.readOnly}
                      onclick={() => openManage(node)}
                    >
                      Manage
                    </button>
                  {/if}
                  <button
                    class="btn sm danger"
                    type="button"
                    style="min-width:auto;height:30px;padding:0 11px"
                    disabled={$session.readOnly}
                    onclick={() => openRemoveModal(node)}
                  >
                    {isAgent ? 'Leave' : 'Remove'}
                  </button>
                </div>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <div class="mcard-list">
      {#each visibleRouters as node, i (i)}
        <div class="mcard">
          <div class="mcard-h">
            <div class="cname" style="min-width:0">
              <span class="mi"><Icon name="d-router" size={17} /></span>
              <span><b>{node.name || node.ip || 'Router'}</b><small class="mono">{node.ip || '—'}</small></span>
            </div>
            <span class={nodeBadge(nodeKindOf(node.role, node.mode))}>{routerModeLabel(node)}</span>
          </div>
          <div class="mcard-meta">
            <span>
              Link: {node.signal != null && node.signal !== ''
                ? `Wireless (${node.signal} dBm)`
                : node.backhaul === 'wireless'
                  ? 'Wireless'
                  : 'Wired'}
            </span>
            {#each statusesByIp.get(node.ip || node.name || '') ?? [] as st (st.label)}<span
                class="statechip {st.cls}"
                title={st.title}
              >
                {st.label}
              </span>{/each}
          </div>
          <div class="mcard-actions">
            {#if !isAgent && isOutOfSync(node) && !$session.readOnly && node.ip}
              <button
                class="btn sm primary"
                type="button"
                disabled={syncingIp === node.ip || node.online === false}
                onclick={() => void syncRowNow(node)}
              >
                {syncingIp === node.ip ? 'Syncing…' : 'Sync now'}
              </button>
            {/if}
            {#if !isAgent}
              <button class="btn sm" type="button" disabled={$session.readOnly} onclick={() => openManage(node)}>
                Manage
              </button>
            {/if}
            <button
              class="btn sm danger"
              type="button"
              disabled={$session.readOnly}
              onclick={() => openRemoveModal(node)}
            >
              {isAgent ? 'Leave' : 'Remove'}
            </button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .node-status {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
</style>
