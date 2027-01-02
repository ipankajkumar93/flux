<script lang="ts">
  import { tr } from '../../lib/i18n';
  // LAN → Ports & Routes: read-only port map (VLAN editing lives in Network Segments, the one validated
  // VLAN engine) and static IPv4 routes, each change under a rollback confirm.
  import SegmentPortMap from '../SegmentPortMap.svelte';
  import { go, session } from '../../lib/stores';
  import { failText, toast } from '../../lib/toast';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { onMount } from 'svelte';
  import { DEFAULT_NETMASK } from '../../lib/defaults';
  import { isCidr6, isIpv4, isIpv6, isNetmask } from '../../lib/validate';
  import { loadSegmentsSnapshot, type SegmentsSnapshot } from '../../lib/segments';
  import { addStaticRoute, deleteNetworkSection, type NetInterfaceStatus, type StaticRoute } from '../../lib/lan';
  import { routeIfOptions, type RouteDraft } from '../../lib/lanView';
  import Icon from '../Icon.svelte';
  import Loading from '../Loading.svelte';

  interface Props {
    /** Kept by the page, so it is read once and not on every tab change. */
    portSnap: SegmentsSnapshot | null;
    routes: StaticRoute[];
    ifaces: NetInterfaceStatus[];
    busy: boolean;
    /** Kept by the page so a typed route survives switching tabs. */
    draft: RouteDraft;
    /** Re-read the page (rollback confirm keep / revert). */
    onReload: () => Promise<void>;
  }

  let {
    portSnap = $bindable(),
    routes,
    ifaces,
    busy = $bindable(),
    draft = $bindable(),
    onReload
  }: Props = $props();

  let portSnapLoading = $state(false);
  let portSnapErr = $state('');
  async function loadPortSnap() {
    portSnapLoading = true;
    portSnapErr = '';
    try {
      portSnap = await loadSegmentsSnapshot();
    } catch {
      portSnapErr = 'Could not read the switch port layout from the router.';
    } finally {
      portSnapLoading = false;
    }
  }
  onMount(() => {
    if (!portSnap) void loadPortSnap();
  });

  const ifOptions = $derived(routeIfOptions(ifaces, draft.iface));

  async function addRoute() {
    if ([draft.target, draft.gateway].some((a) => isIpv6(a.trim()) || isCidr6(a))) {
      toast(tr('lanPortsRoutesTab.onlyIpv4', 'Only IPv4 routes can be added here, and this is an IPv6 address.'), 'error');
      return;
    }
    if (!isIpv4(draft.target) || !isNetmask(draft.mask) || !isIpv4(draft.gateway)) {
      toast(tr('lanPortsRoutesTab.enterValidTargetNetmaskAnd', 'Enter valid target, netmask, and gateway IPs'), 'error');
      return;
    }
    busy = true;
    try {
      const typed = draft.target.trim();
      const stored = await addStaticRoute({
        iface: draft.iface,
        target: typed,
        netmask: draft.mask,
        gateway: draft.gateway
      });
      if (stored !== typed) {
        toast(
          tr('lanPortsRoutesTab.routeSavedAsNetworkWith', 'Route saved as network {stored} ({typed} with mask {v} covers the whole {stored} network).', { stored, typed, v: draft.mask.trim() }),
          'info'
        );
      }
      draft.target = '';
      draft.gateway = '';
      startRollbackConfirm('Static route', { onKeep: onReload, onRevert: onReload });
    } catch (e) {
      toast(failText(tr('lanPortsRoutesTab.couldNotAddRoute', 'Could not add route'), e), 'error');
    } finally {
      busy = false;
    }
  }

  async function delNet(id: string) {
    busy = true;
    try {
      await deleteNetworkSection(id);
      startRollbackConfirm('Network update', { onKeep: onReload, onRevert: onReload });
    } catch {
      toast(tr('lanPortsRoutesTab.couldNotRemoveItem', 'Could not remove item'), 'error');
    } finally {
      busy = false;
    }
  }

  const onEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void addRoute();
    }
  };
</script>

<div class="panel u-max-w-820 u-mb-16">
  <div class="panel-h">
    <h2>{tr('lanPortsRoutesTab.portsVlans', 'Ports & VLANs')}</h2>
    <button class="btn sm u-ml-auto" type="button" onclick={() => go('network-segments')}>
      {tr('lanPortsRoutesTab.manageInNetworkSegments', 'Manage in Network Segments ›')}
    </button>
  </div>
  <div class="panel-b">
    <p class="hint u-m-0-0-12">
      {tr('lanPortsRoutesTab.whichNetworkEachWiredPort', 'Which network each wired port belongs to. To put ports on a separate VLAN (IoT, cameras, guests), use')} <b>
        {tr('lanPortsRoutesTab.networkSegments', 'Network Segments')}
      </b>{tr('lanPortsRoutesTab.itKeepsYourMainNetwork', ': it keeps your main network and the port you are connected through working.')}
    </p>
    {#if portSnapLoading && !portSnap}
      <Loading at="lan-ports" inline />
    {:else if portSnapErr}
      <p class="u-c-crit-text u-m-0">
        {portSnapErr} <button class="link-btn" type="button" onclick={() => void loadPortSnap()}>{tr('common.retry', 'Retry')}</button>
      </p>
    {:else if portSnap && portSnap.inventory.model === 'none'}
      <p class="hint u-m-0">
        {tr('lanPortsRoutesTab.thisRouterHasNoConfigurable', 'This router has no configurable switch ports (single port or no VLAN-capable switch).')}
      </p>
    {:else if portSnap}
      <SegmentPortMap
        mode="matrix"
        inventory={portSnap.inventory}
        segments={portSnap.segments}
        portStates={portSnap.portStates}
        mgmtVlanId={portSnap.mgmtVlanId}
        mgmtUntaggedPorts={portSnap.mgmtUntaggedPorts}
      />
    {/if}
  </div>
</div>

<div class="panel u-max-w-820">
  <div class="panel-h">
    <h2>{tr('lanPortsRoutesTab.staticRoutes', 'Static Routes')}</h2>
    <span class="statechip {routes.length ? 'st-ok' : 'st-sched'}">{tr('lanPortsRoutesTab.configured', '{count} configured', { count: routes.length })}</span>
  </div>
  <div class="panel-b">
    {#each routes as r (r.id)}
      <div class="devrow2">
        <div><b class="mono">{r.target} / {r.netmask}</b><small class="mono">{tr('lanPortsRoutesTab.via', 'via {gateway} ({iface})', { gateway: r.gateway, iface: r.iface })}</small></div>
        {#if !$session.readOnly}<button
            class="btn sm ghost"
            onclick={() => delNet(r.id)}
            aria-label={`Remove route ${r.target}`}
          >
            <Icon name="i-trash" size={14} />
            {tr('common.remove', 'Remove')}
          </button>{/if}
      </div>
    {/each}
    {#if !routes.length}<p class="hint u-m-0-0-10">{tr('lanPortsRoutesTab.noStaticRoutesConfigured', 'No static routes configured.')}</p>{/if}
    {#if !$session.readOnly}
      <div class="u-flex u-gap-8 u-flex-wrap u-mt-10">
        <select bind:value={draft.iface} class="u-flex-0-1-120 u-min-w-100" aria-label={tr('lanPortsRoutesTab.routeInterface', 'Route interface')}>
          {#each ifOptions as n (n)}<option value={n}>{n}</option>{/each}
        </select>
        <input
          type="text"
          class="mono u-flex-1-1-140 u-min-w-0"
          bind:value={draft.target}
          aria-label={tr('lanPortsRoutesTab.targetNetwork', 'Target network')}
          placeholder={tr('lanPortsRoutesTab.targetIp10200', 'Target IP (10.20.0.0)')}
          onkeydown={onEnter}
        />
        <input
          type="text"
          class="mono u-flex-1-1-130 u-min-w-0"
          bind:value={draft.mask}
          aria-label={tr('common.subnetMask', 'Subnet mask')}
          placeholder={DEFAULT_NETMASK}
          onkeydown={onEnter}
        />
        <input
          type="text"
          class="mono u-flex-1-1-140 u-min-w-0"
          bind:value={draft.gateway}
          aria-label={tr('common.gateway', 'Gateway')}
          placeholder={tr('lanPortsRoutesTab.gateway19216812', 'Gateway (192.168.1.2)')}
          onkeydown={onEnter}
        />
        <button class="btn primary" onclick={addRoute} disabled={busy}>{tr('lanPortsRoutesTab.addRoute', 'Add route')}</button>
      </div>
    {/if}
  </div>
</div>
