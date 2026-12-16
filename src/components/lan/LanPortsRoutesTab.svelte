<script lang="ts">
  // LAN → Ports & Routes: read-only port map (VLAN editing lives in Network Segments, the one validated
  // VLAN engine) and static IPv4 routes, each change under a rollback confirm.
  import SegmentPortMap from '../SegmentPortMap.svelte';
  import { go, session } from '../../lib/stores';
  import { toast } from '../../lib/toast';
  import { startRollbackConfirm } from '../../lib/confirm';
  import { DEFAULT_NETMASK } from '../../lib/defaults';
  import { isIpv4, isNetmask } from '../../lib/validate';
  import type { SegmentsSnapshot } from '../../lib/segments';
  import { addStaticRoute, deleteNetworkSection, type NetInterfaceStatus, type StaticRoute } from '../../lib/lan';
  import { routeIfOptions, type RouteDraft } from '../../lib/lanView';

  interface Props {
    portSnap: SegmentsSnapshot | null;
    portSnapLoading: boolean;
    portSnapErr: string;
    routes: StaticRoute[];
    ifaces: NetInterfaceStatus[];
    busy: boolean;
    /** Kept by the page so a typed route survives switching tabs. */
    draft: RouteDraft;
    onRetryPorts: () => void;
    /** Re-read the page (rollback confirm keep / revert). */
    onReload: () => Promise<void>;
  }

  let {
    portSnap,
    portSnapLoading,
    portSnapErr,
    routes,
    ifaces,
    busy = $bindable(),
    draft = $bindable(),
    onRetryPorts,
    onReload
  }: Props = $props();

  const ifOptions = $derived(routeIfOptions(ifaces, draft.iface));

  async function addRoute() {
    if (!isIpv4(draft.target) || !isNetmask(draft.mask) || !isIpv4(draft.gateway)) {
      toast('Enter valid target, netmask, and gateway IPs', 'error');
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
          `Route saved as network ${stored} (${typed} with mask ${draft.mask.trim()} covers the whole ${stored} network).`,
          'info'
        );
      }
      draft.target = '';
      draft.gateway = '';
      startRollbackConfirm('Static route', { onKeep: onReload, onRevert: onReload });
    } catch {
      toast('Could not add route', 'error');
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
      toast('Could not remove item', 'error');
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

<div class="panel" style="max-width:820px;margin-bottom:16px">
  <div class="panel-h">
    <h2>Ports &amp; VLANs</h2>
    <button class="btn sm" type="button" style="margin-left:auto" onclick={() => go('segments')}>
      Manage in Network Segments ›
    </button>
  </div>
  <div class="panel-b">
    <p class="hint" style="margin:0 0 12px">
      Which network each wired port belongs to. To put ports on a separate VLAN (IoT, cameras, guests), use <b>
        Network Segments
      </b>: it keeps your main network and the port you are connected through working.
    </p>
    {#if portSnapLoading && !portSnap}
      <div class="skel" style="height:120px"></div>
    {:else if portSnapErr}
      <p style="color:var(--crit);margin:0">
        {portSnapErr} <button class="link-btn" type="button" onclick={onRetryPorts}>Retry</button>
      </p>
    {:else if portSnap && portSnap.inventory.model === 'none'}
      <p class="hint" style="margin:0">
        This router has no configurable switch ports (single port or no VLAN-capable switch).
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

<div class="panel" style="max-width:820px">
  <div class="panel-h">
    <h2>Static Routes</h2>
    <span class="statechip {routes.length ? 'st-ok' : 'st-sched'}">{routes.length} configured</span>
  </div>
  <div class="panel-b">
    {#each routes as r (r.id)}
      <div class="devrow2">
        <div><b class="mono">{r.target} / {r.netmask}</b><small class="mono">via {r.gateway} ({r.iface})</small></div>
        {#if !$session.readOnly}<button
            class="btn sm ghost"
            onclick={() => delNet(r.id)}
            aria-label={`Remove route ${r.target}`}
          >
            Remove
          </button>{/if}
      </div>
    {/each}
    {#if !routes.length}<p class="hint" style="margin:0 0 10px">No static routes configured.</p>{/if}
    {#if !$session.readOnly}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        <select bind:value={draft.iface} style="flex:0 1 120px;min-width:100px" aria-label="Route interface">
          {#each ifOptions as n (n)}<option value={n}>{n}</option>{/each}
        </select>
        <input
          type="text"
          class="mono"
          bind:value={draft.target}
          placeholder="Target IP (10.20.0.0)"
          style="flex:1 1 140px;min-width:0"
          onkeydown={onEnter}
        />
        <input
          type="text"
          class="mono"
          bind:value={draft.mask}
          placeholder={DEFAULT_NETMASK}
          style="flex:1 1 130px;min-width:0"
          onkeydown={onEnter}
        />
        <input
          type="text"
          class="mono"
          bind:value={draft.gateway}
          placeholder="Gateway (192.168.1.2)"
          style="flex:1 1 140px;min-width:0"
          onkeydown={onEnter}
        />
        <button class="btn primary" onclick={addRoute} disabled={busy}>Add route</button>
      </div>
    {/if}
  </div>
</div>
