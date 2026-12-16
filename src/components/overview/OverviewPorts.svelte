<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Overview: Physical Ports. Page 1 is this router, then every Adopted / Monitored AP (wrap-around pager).
  // A node's ports are read through its own signed-in session, never with Gateway rights.
  import { untrack } from 'svelte';
  import { fly } from 'svelte/transition';
  import PortRack from '../PortRack.svelte';
  import { getHardwareTelemetry, type HardwareTelemetry } from '../../lib/net';
  import { portActivity, sortPorts } from '../../lib/portView';
  import { beaconAuthStates, getBeaconClient } from '../../lib/beaconSession';
  import { signInNodeOrOpenManage } from '../../lib/nodeSignIn';
  import { stepIndex, type PortPage } from '../../lib/overview';

  type NodePorts = {
    state: 'loading' | 'locked' | 'ok' | 'error';
    ports: HardwareTelemetry['ports'];
    active: Record<string, boolean>;
    totals: Record<string, number>;
  };

  interface Props {
    portPages: PortPage[];
    /** This router's ports, already sorted. */
    sortedPorts: HardwareTelemetry['ports'];
    wanDevice: string;
    portTrafficActive: Record<string, boolean>;
    labelForMac: (mac: string) => string;
  }

  let { portPages, sortedPorts, wanDevice, portTrafficActive, labelForMac }: Props = $props();

  let portPageIdx = $state(0);
  let portDir = $state(1);
  let nodePorts: Record<string, NodePorts> = $state({});
  // A page that left the fleet falls back to this router.
  const shownIdx = $derived(portPageIdx < portPages.length ? portPageIdx : 0);
  const portPage = $derived(portPages[shownIdx] ?? portPages[0]);
  const np = $derived(portPage && !portPage.self ? nodePorts[portPage.ip] : null);
  const shown = $derived(portPage?.self ? sortedPorts : (np?.ports ?? []));

  function stepPortPage(dir: 1 | -1) {
    if (portPages.length < 2) return;
    portDir = dir;
    portPageIdx = stepIndex(shownIdx, dir, portPages.length); // wraps both ways
  }

  async function loadNodePorts(ip: string, authenticated: boolean) {
    if (!ip) return;
    const prev = nodePorts[ip];
    if (!authenticated) {
      nodePorts = { ...nodePorts, [ip]: { state: 'locked', ports: [], active: {}, totals: {} } };
      return;
    }
    if (!prev || prev.state !== 'ok')
      nodePorts = { ...nodePorts, [ip]: { state: 'loading', ports: [], active: {}, totals: {} } };
    try {
      const t = await getHardwareTelemetry(getBeaconClient(ip));
      const act = portActivity(t.ports, prev?.totals ?? {});
      nodePorts = {
        ...nodePorts,
        [ip]: { state: 'ok', ports: sortPorts(t.ports), active: act.active, totals: act.totals }
      };
    } catch {
      nodePorts = {
        ...nodePorts,
        [ip]: {
          state: prev?.state === 'ok' ? 'ok' : 'error',
          ports: prev?.ports ?? [],
          active: {},
          totals: prev?.totals ?? {}
        }
      };
    }
  }

  async function signInNode(ip: string) {
    if (await signInNodeOrOpenManage(ip)) await loadNodePorts(ip, true);
  }

  /** Re-read the visible node's ports (the page poll calls this; hidden pages are never polled). */
  export function refreshVisible() {
    if (portPage && !portPage.self)
      void loadNodePorts(portPage.ip, Boolean($beaconAuthStates[portPage.ip]?.authenticated));
  }

  // Load when a node page becomes visible or its sign-in state changes.
  $effect(() => {
    const page = portPage;
    if (!page || page.self) return;
    const authenticated = Boolean($beaconAuthStates[page.ip]?.authenticated);
    untrack(() => void loadNodePorts(page.ip, authenticated));
  });
</script>

<div class="panel" style="margin-bottom:18px">
  <div class="panel-h">
    <h2>
      {tr('common.physicalPorts', 'Physical Ports')} <span class={portPage?.cls} style="margin-left:4px">{portPage?.name}</span>
      {#if shown.length}<span class="cnt-pill">{shown.filter((p) => p.up).length} / {shown.length}</span>{/if}
    </h2>
    {#if portPages.length > 1}
      <div class="pp-nav" role="group" aria-label={tr('overviewPorts.chooseRouter', 'Choose router')}>
        <button type="button" class="btn icon-only ghost" aria-label={tr('overviewPorts.previousRouter', 'Previous router')} onclick={() => stepPortPage(-1)}>
          ‹
        </button>
        <span class="hint mono" aria-live="polite">{shownIdx + 1} / {portPages.length}</span>
        <button type="button" class="btn icon-only ghost" aria-label={tr('overviewPorts.nextRouter', 'Next router')} onclick={() => stepPortPage(1)}>
          ›
        </button>
      </div>
    {/if}
  </div>
  <div class="panel-b pp-body" style="padding:16px 20px">
    {#key portPage?.ip}
      <div in:fly={{ x: 40 * portDir, duration: 180 }}>
        {#if portPage?.self}
          <PortRack ports={sortedPorts} {wanDevice} active={portTrafficActive} {labelForMac} />
        {:else if !np || np.state === 'loading'}
          <div class="skel" style="height:96px"></div>
        {:else if np.state === 'locked'}
          <div class="pp-msg">
            <span>{tr('overviewPorts.signInTo', 'Sign in to')} <b>{portPage?.name}</b> {tr('overviewPorts.toSeeItsPorts', 'to see its ports.')}</span>
            <button type="button" class="btn sm primary" onclick={() => portPage && signInNode(portPage.ip)}>
              {tr('common.signIn', 'Sign in')}
            </button>
          </div>
        {:else if np.state === 'error' || !np.ports.length}
          <div class="pp-msg">
            <span>
              {np.state === 'error'
                ? `Could not read the ports of ${portPage?.name}.`
                : `${portPage?.name} reports no physical ports.`}
            </span>
            <button type="button" class="btn sm" onclick={() => portPage && loadNodePorts(portPage.ip, true)}>
              {tr('common.retry', 'Retry')}
            </button>
          </div>
        {:else}
          <PortRack ports={np.ports} active={np.active} {labelForMac} />
        {/if}
      </div>
    {/key}
  </div>
</div>

<style>
  .pp-nav {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .pp-nav .btn {
    font-size: 18px;
    line-height: 1;
  }
  .pp-body {
    overflow: hidden;
  }
  .pp-msg {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    min-height: 96px;
    color: var(--muted);
  }
</style>
