<script lang="ts">
  import { tr } from '../lib/i18n';
  import { onMount, onDestroy, untrack } from 'svelte';
  import BeaconsInfoPanel from '../components/beacons/BeaconsInfoPanel.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import BeaconsManageView from '../components/beacons/BeaconsManageView.svelte';
  import BeaconsAddRouter from '../components/beacons/BeaconsAddRouter.svelte';
  import ReadyToAdoptCard from '../components/beacons/ReadyToAdoptCard.svelte';
  import BeaconsStandalone from '../components/beacons/BeaconsStandalone.svelte';
  import BeaconsList from '../components/beacons/BeaconsList.svelte';
  import BeaconsRemoveModal from '../components/beacons/BeaconsRemoveModal.svelte';
  import { loadApState, type ApState } from '../lib/apMode';
  import { nodeNameOf, noteNodeNames } from '../lib/nodeNames';
  import { noteMeshStatus } from '../lib/meshMembership';
  import { notePairing, pairStateOf } from '../lib/meshPairing';
  import { pairSignedIn } from '../lib/beaconSession';
  import { reconcileOutOfSyncNodes, type ManagedBeacon } from '../lib/meshSync';
  import { ensureRouterClockSynced, type ClockSyncResult } from '../lib/timeSync';
  import { bumpDeviceConfig, pageMeta, pendingManageBeaconIp, session, goSub, subPath } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { call } from '../lib/ubus';
  import { refreshFleetUpdateChecks } from '../lib/update';
  import { enrichLivePeerHostnames } from '../lib/beaconsLive';
  import Notice from '../components/Notice.svelte';
  import Loading from '../components/Loading.svelte';
  import {
    BEACONS_POLL_MS,
    managedFromNode,
    nodesSignature,
    type JoinCodePair,
    type MeshInfo,
    type MeshNode,
    type MeshStatus
  } from '../lib/beaconsView';

  let loading = $state(true);
  let hasLoadedOnce = false;
  let refreshingNodes = $state(false);
  let autoPollingNodes = $state(false);
  let lastBeaconsUpdatedAt = $state(0);
  let meshInstalled = $state(false);
  let meshStatus = $state<MeshStatus | null>(null);
  let meshInfo = $state<MeshInfo>({});
  let meshNodes = $state<MeshNode[]>([]);
  let apState = $state<ApState | null>(null);
  let clockBanner = $state<ClockSyncResult | null>(null);
  let managedBeacon = $state<ManagedBeacon | null>(null);
  let removeTarget = $state<MeshNode | null>(null);
  let removeModal = $state<ReturnType<typeof BeaconsRemoveModal>>();
  let joinModalOpen = $state(false);

  // Kept here (not in the add-router card) so they survive opening Manage and coming back.
  let showAddRouter = $state(false);
  let pairMode = $state<'' | 'auto' | 'plain'>('');
  let joinCode = $state<JoinCodePair | null>(null);
  let beaconsPollTimer: ReturnType<typeof setInterval> | undefined;
  let lastNodesSig = '';
  let didInitialDeepScan = false;

  let isAgent = $derived(meshStatus?.role === 'agent');
  /** A Monitored AP is only watched by the Gateway: it is in the Gateway's network, not in its mesh. */
  let isMonitoredAgent = $derived(isAgent && meshStatus?.mode === 'monitor');
  // Names render through the shared store so a rename anywhere shows up here at once.
  let addedRouters = $derived(meshNodes.filter((n) => !n.self).map((n) => ({ ...n, name: $nodeNameOf(n.ip, n.name) })));
  let visibleRouters = $derived(isAgent ? gatewayOnly() : addedRouters);
  let gatewayRev = $derived(
    meshStatus?.role === 'controller'
      ? meshStatus?.profile_rev || ''
      : addedRouters.find((n) => n.role === 'controller')?.profile_rev || ''
  );

  /** An AP sees only its Gateway: from the scan, else from its own config. */
  function gatewayOnly(): MeshNode[] {
    const gws = addedRouters.filter((n) => n.role === 'controller');
    if (gws.length > 0) return [gws[0]!]; // length checked on the line above
    const gwIp = meshStatus?.gateway_ip || apState?.lanGateway || '';
    return gwIp
      ? [
          {
            name: $nodeNameOf(gwIp, 'Gateway'),
            ip: gwIp,
            role: 'controller',
            mode: 'adopt',
            backhaul: meshStatus?.backhaul || 'wired',
            online: true
          }
        ]
      : [];
  }

  function openManage(n: MeshNode) {
    if (isAgent) {
      toast(tr('beacons.onlyTheGatewayCanManage', 'Only the Gateway can manage other routers in the network.'), 'info');
      return;
    }
    if (!n.ip) {
      toast(tr('beacons.beaconHasNoIpAddress', 'Beacon has no IP address yet'), 'error');
      return;
    }
    // The open tab stays when another router is picked in the list next to it.
    goSub([n.ip, managedBeacon ? ($subPath[1] ?? '') : '']);
  }

  // The address says which router is managed (#beacons/192.168.1.2/wifi): Back closes it, Forward opens it again.
  $effect.pre(() => {
    const ip = $subPath[0] ?? '';
    const node = isAgent ? undefined : meshNodes.find((n) => n.ip === ip && !n.self);
    untrack(() => {
      if (ip !== (managedBeacon?.ip ?? '')) managedBeacon = ip && node ? managedFromNode(node, ip) : null;
    });
  });
  /** Changed by its page or by Remove: the address follows without a step for Back. */
  function setManaged(v: ManagedBeacon | null) {
    managedBeacon = v;
    if ((v?.ip ?? '') !== ($subPath[0] ?? '')) goSub(v?.ip ? [v.ip, ...$subPath.slice(1)] : [], { replace: true });
  }

  function openRemoveModal(n: MeshNode) {
    removeModal?.openRemoveModal(n);
  }

  async function load(forceRefresh = false, silent = false) {
    if (forceRefresh && !silent) {
      refreshingNodes = true;
    } else if (forceRefresh && silent) {
      autoPollingNodes = true;
    } else if (!hasLoadedOnce && !silent) {
      loading = true;
    }
    let needInitialDeepScan = false;
    try {
      const clk = await ensureRouterClockSynced({ readOnly: Boolean($session.readOnly) });
      clockBanner = clk.status === 'ok' || clk.status === 'corrected' ? null : clk;
      if (clk.status === 'corrected' && !silent) toast(clk.message, 'info');

      const res = await call<MeshStatus>('flux.mesh', 'status', {}, { retries: 0 });
      meshInstalled = true;
      meshStatus = res ?? {};
      noteMeshStatus(meshStatus); // join, leave or mode change: the role in the top bar follows at once
      const [infoRes, nodesRes, apRes] = await Promise.all([
        call<MeshInfo>('flux.mesh', 'info', {}, { retries: 0 }).catch(() => ({})),
        call<{ nodes?: MeshNode[] }>('flux.mesh', 'nodes', forceRefresh ? { refresh: true } : {}, {
          retries: 0,
          timeoutMs: forceRefresh ? 25_000 : 20_000
        }).catch(() => null),
        loadApState().catch(() => null)
      ]);
      meshInfo = infoRes ?? {};
      let nextNodes = Array.isArray(nodesRes?.nodes) ? nodesRes.nodes : hasLoadedOnce ? meshNodes : [];
      if (nodesRes === null && forceRefresh && !silent) {
        toast(tr('beacons.beaconScanTimedOutKeeping', 'Beacon scan timed out — keeping previous list'), 'info');
      }
      if (forceRefresh && meshStatus?.role !== 'agent' && nextNodes.length > 0) {
        nextNodes = await enrichLivePeerHostnames(nextNodes);
      }
      notePairing(nextNodes);
      if (meshStatus?.role === 'controller' && !$session.readOnly) {
        // Signed in to it already (an access point from before pairing): no need to ask again.
        await pairSignedIn(nextNodes.map((n) => n.ip ?? ''));
        nextNodes = nextNodes.map((n) => (n.paired === 'no' && pairStateOf(n.ip ?? '') === 'yes' ? { ...n, paired: 'yes' } : n));
      }
      const nextSig = nodesSignature(nextNodes);
      const changed = Boolean(lastNodesSig && nextSig !== lastNodesSig);
      lastNodesSig = nextSig;
      meshNodes = nextNodes;
      noteNodeNames(nextNodes);
      apState = apRes;
      lastBeaconsUpdatedAt = Date.now();

      if (!forceRefresh && !didInitialDeepScan && (meshStatus?.role === 'controller' || meshStatus?.role === 'agent')) {
        didInitialDeepScan = true;
        needInitialDeepScan = true;
      }

      if (managedBeacon?.ip) {
        const refreshed = meshNodes.find((n) => n.ip === managedBeacon?.ip && !n.self);
        if (refreshed) {
          managedBeacon = managedFromNode(refreshed, refreshed.ip || managedBeacon.ip);
        }
      }

      if (changed) bumpDeviceConfig();

      if (meshStatus?.role !== 'agent') {
        reconcileOutOfSyncNodes(meshNodes, String(meshStatus?.profile_rev || ''));
      }
      const deepIp = $pendingManageBeaconIp;
      if (deepIp) {
        const hit =
          meshStatus?.role !== 'agent'
            ? meshNodes.find((n) => n.ip === deepIp && !n.self && n.role !== 'controller')
            : undefined;
        pendingManageBeaconIp.set(null);
        if (hit) openManage(hit);
      }
      if (!$session.readOnly && meshStatus?.role !== 'agent') {
        void refreshFleetUpdateChecks({ forceRefresh: forceRefresh && !silent }).catch(() => {});
      }
    } catch {
      if (!silent && !hasLoadedOnce) {
        meshInstalled = false;
        meshStatus = null;
        meshInfo = {};
        meshNodes = [];
        apState = null;
      }
    } finally {
      hasLoadedOnce = true;
      loading = false;
      refreshingNodes = false;
      autoPollingNodes = false;
    }
    if (needInitialDeepScan && !joinModalOpen && !removeTarget) {
      void load(true, true);
    }
  }

  onMount(() => {
    void load(false);
    beaconsPollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (meshStatus?.role === 'standalone') return;
      if (!joinModalOpen && !removeTarget && !refreshingNodes && !loading) {
        void load(true, true);
      }
    }, BEACONS_POLL_MS);
  });
  onDestroy(() => {
    clearInterval(beaconsPollTimer);
  });
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('beacons.centralizedManagementAdoptionAndHealth', 'Centralized management, adoption, and health monitoring for all access points across your network.')}</p>
  </div>
</div>

{#if managedBeacon}
  <BeaconsManageView
    bind:managedBeacon={() => managedBeacon!, setManaged}
    {visibleRouters}
    {addedRouters}
    gatewayIp={apState?.lanIp || ''}
    {gatewayRev}
    {openManage}
    {openRemoveModal}
    {load}
    onClose={() => goSub([])}
  />
{:else}
  {#if clockBanner && (clockBanner.status === 'clock_suspect' || clockBanner.status === 'readonly_blocked' || clockBanner.status === 'mismatch')}
    <Notice>{clockBanner.message}</Notice>
  {/if}

  {#if loading}
    <Loading />
  {:else if !meshInstalled}
    <BeaconsInfoPanel kind="not-installed" {isMonitoredAgent} {load} />
  {:else if meshStatus?.role === 'controller'}
    <BeaconsAddRouter bind:meshStatus bind:showAddRouter bind:pairMode bind:joinCode />
    <ReadyToAdoptCard onAdopted={() => load(true, false)} />
  {:else if meshStatus?.role === 'agent'}
    <BeaconsInfoPanel kind="agent" {isMonitoredAgent} {load} />
  {:else}
    <BeaconsStandalone bind:showAddRouter {meshInfo} {apState} bind:clockBanner bind:joinModalOpen {load} />
  {/if}

  {#if !loading && meshInstalled}
    <BeaconsList
      {visibleRouters}
      {isAgent}
      meshRole={meshStatus?.role || ''}
      {gatewayRev}
      {refreshingNodes}
      {autoPollingNodes}
      {lastBeaconsUpdatedAt}
      {openManage}
      {openRemoveModal}
      {load}
    />
  {/if}

  <LuciMap
    maxWidth="none"
    rows={[
      {
        what: 'Add another router / Join an existing mesh',
        luci: 'Network → Wireless (flux-mesh rpcd)',
        config: 'flux.mesh status / preview_join / join'
      },
      {
        what: 'Wired Access Point conversion',
        luci: 'Network → Interfaces & Network → DHCP',
        config: '/etc/config/network / dhcp'
      },
      {
        what: 'Mesh Wi-Fi & AP Operation Mode',
        luci: 'Network → Wireless / Interfaces',
        config: '/etc/config/wireless · /etc/config/system'
      }
    ]}
  />
{/if}

<BeaconsRemoveModal
  bind:this={removeModal}
  bind:removeTarget
  bind:managedBeacon={() => managedBeacon, setManaged}
  {isAgent}
  {isMonitoredAgent}
  {meshStatus}
  {apState}
  {meshNodes}
  {load}
/>
