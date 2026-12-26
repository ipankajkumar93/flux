<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacons → Manage: the routers list on the side and the chosen beacon's detail page.
  import Icon from '../Icon.svelte';
  import ApDetailPage from '../ApDetailPage.svelte';
  import { nodeBadge, nodeKindOf } from '../../lib/fleet';
  import { meshSyncState, type ManagedBeacon } from '../../lib/meshSync';
  import {
    go,
    pendingHealthOrigin,
    pendingHealthTargetIp,
    pendingSignInReturn,
    returnFromSignIn
  } from '../../lib/stores';
  import { outOfSync, routerModeLabel, type MeshNode } from '../../lib/beaconsView';

  interface Props {
    managedBeacon: ManagedBeacon;
    visibleRouters: MeshNode[];
    addedRouters: MeshNode[];
    gatewayIp: string;
    gatewayRev: string;
    openManage: (n: MeshNode) => void;
    openRemoveModal: (n: MeshNode) => void;
    load: (forceRefresh?: boolean, silent?: boolean) => Promise<void>;
    onClose: () => void;
  }

  let {
    managedBeacon = $bindable(),
    visibleRouters,
    addedRouters,
    gatewayIp,
    gatewayRev,
    openManage,
    openRemoveModal,
    load,
    onClose
  }: Props = $props();

  function isOutOfSync(n: MeshNode): boolean {
    return outOfSync(n, gatewayRev, $meshSyncState.outOfSyncIps);
  }
</script>

<div class="beacons-master">
  <aside class="panel beacon-side" aria-label={tr('beaconsManageView.beaconsList', 'Beacons list')}>
    <div class="panel-h">
      <h2>{tr('beaconsManageView.beacons', 'Beacons')} <span class="cnt-pill">{visibleRouters.length}</span></h2>
    </div>
    <div class="panel-b devlist u-p-10 u-gap-6">
      {#each visibleRouters as node, i (i)}
        {@const active = node.ip && managedBeacon.ip === node.ip}
        <button type="button" class="devrow2" class:sel={active} onclick={() => openManage(node)}>
          <span class="ic"><Icon name="d-router" size={16} /></span>
          <span class="dn">
            <b>{node.name || node.ip || tr('common.router', 'Router')}</b>
            <small class="mono">{node.ip || '—'}</small>
            <span class="dev-flags">
              <span class={nodeBadge(nodeKindOf(node.role, node.mode))}>{routerModeLabel(node)}</span>
              {#if node.online === false}
                <span class="statechip st-paused">{tr('common.offline', 'Offline')}</span>
              {/if}
              {#if isOutOfSync(node)}
                <span class="statechip st-paused">{tr('common.outOfSync', 'Out of sync')}</span>
              {/if}
            </span>
          </span>
        </button>
      {/each}
    </div>
  </aside>
  <div class="beacon-main">
    <ApDetailPage
      bind:beacon={managedBeacon}
      {gatewayIp}
      gatewayProfileRev={gatewayRev}
      backLabel={$pendingSignInReturn?.ip === managedBeacon.ip ? 'Back' : 'Beacons'}
      {onClose}
      onRefreshBeacons={() => load(true, true)}
      onOpenHealth={(ip) => {
        pendingHealthOrigin.set({ route: 'beacons', beaconIp: ip });
        pendingHealthTargetIp.set(ip);
        go('hub-diag', 'health');
      }}
      onAuthSuccess={(ip) => {
        returnFromSignIn(ip);
      }}
      onRemoveBeacon={() => {
        if (!managedBeacon) return;
        const match = addedRouters.find((n) => n.ip === managedBeacon?.ip) || {
          ip: managedBeacon.ip,
          ...(managedBeacon.name !== undefined ? { name: managedBeacon.name } : {}),
          ...(managedBeacon.mode !== undefined ? { mode: managedBeacon.mode } : {})
        };
        openRemoveModal(match);
      }}
    />
  </div>
</div>

<style>
  .beacons-master {
    display: grid;
    grid-template-columns: 235px minmax(0, 1fr);
    gap: 16px;
    align-items: start;
  }
  .beacon-side {
    position: sticky;
    top: 74px;
    max-height: calc(100vh - 96px);
    overflow-y: auto;
  }
  .beacon-main {
    min-width: 0;
  }
  @media (max-width: 900px) {
    .beacons-master {
      grid-template-columns: 1fr;
    }
    .beacon-side {
      position: static;
      max-height: none;
    }
  }
</style>
