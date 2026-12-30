<script lang="ts">
  import { privacyHidden } from '../../lib/privacy';
  import { tr } from '../../lib/i18n';
  import TopoFlow from './TopoFlow.svelte';
  // Overview: live topology. Internet → this router → one hub per client band (+ Beacons); a tapped hub
  // expands into its devices or nodes. Selecting Internet, the router or a node fills the detail panel;
  // a device opens the device drawer.
  import Icon from '../Icon.svelte';
  import AutoRefreshBadge from '../AutoRefreshBadge.svelte';
  import { bandName, bandStroke, formatPortSpeed } from '../../lib/net';
  import type { Band, Client } from '../../lib/clients';
  import type { FleetBeaconNode } from '../../lib/fleet';
  import {
    TOPO,
    TOPOLOGY_POLL_MS,
    beaconLinkText,
    devX,
    devY,
    devLinks,
    hubX,
    rowGapFor,
    topoHeight,
    topologyHubs
  } from '../../lib/overview';
  import { inspectedDeviceMac } from '../../lib/stores';

  /** A blur looks like a smudge in a drawing, so hidden counts and names are dots here. */
  const HIDDEN_COUNT = '•••';
  const nameShown = (name: string) => ($privacyHidden ? '•••••' : name);

  interface Props {
    clients: Client[];
    fleetBeacons: FleetBeaconNode[];
    routerModel: string;
    selected: string;
    refreshing: boolean;
    lightRefreshing: boolean;
    updatedAt: number;
    onRefresh: () => void;
  }

  let {
    clients,
    fleetBeacons,
    routerModel,
    selected = $bindable(),
    refreshing,
    lightRefreshing,
    updatedAt,
    onRefresh
  }: Props = $props();

  const { VW, Y } = TOPO;
  let expandedBand: Band | 'beacons' | null = $state(null);

  const topoHubs = $derived(topologyHubs(clients, fleetBeacons.length, bandName, bandStroke));
  const offline = tr('common.offline', 'Offline');
  const away = $derived(fleetBeacons.filter((b) => !b.reachable).length);
  /** Said at the hub too, so it is seen without opening it. */
  const awayText = $derived(away ? ` · ${tr('overviewTopology.nOffline', '{n} offline', { n: away })}` : '');
  // A hub that disappeared (its last device left, or the fleet emptied) collapses.
  $effect(() => {
    if (expandedBand && !topoHubs.some((h) => h.key === expandedBand)) expandedBand = null;
  });
  const expandedItems = $derived(
    expandedBand && expandedBand !== 'beacons' ? clients.filter((c) => c.band === expandedBand) : []
  );
  const expandedBeacons = $derived(expandedBand === 'beacons' ? fleetBeacons : []);
  const expandedHubIdx = $derived(expandedBand ? topoHubs.findIndex((h) => h.key === expandedBand) : -1);
  const expandedHubX = $derived(expandedHubIdx >= 0 ? hubX(expandedHubIdx, topoHubs.length) : TOPO.RX);
  const rowGap = $derived(rowGapFor(expandedBand));
  const svgH = $derived(
    topoHeight(expandedBand, expandedBand === 'beacons' ? expandedBeacons.length : expandedItems.length)
  );

  function toggleBand(b: Band | 'beacons') {
    expandedBand = expandedBand === b ? null : b;
  }

  /** Enter / Space on an SVG node acts like a click. */
  function onKey(e: KeyboardEvent, act: () => void) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    act();
  }

  // one path per expanded device, fanned out under the hub (src/lib/overview.ts devLinks)
  const devPaths = $derived.by(() => {
    const n = expandedBand === 'beacons' ? expandedBeacons.length : expandedItems.length;
    return devLinks(
      expandedHubX,
      Array.from({ length: n }, (_, i) => ({ x: devX(i, n), y: devY(i, rowGap) }))
    );
  });
</script>

<div class="panel">
  <div class="panel-h u-flex-wrap u-gap-8">
    <h2>{tr('overviewTopology.topology', 'Topology')}</h2>
    <div class="u-flex u-items-center u-gap-8 u-ml-auto">
      <AutoRefreshBadge
        intervalMs={TOPOLOGY_POLL_MS}
        active={true}
        refreshing={refreshing || lightRefreshing}
        {updatedAt}
      />
      <button
        class="btn sm"
        type="button"
        aria-label={tr('overviewTopology.refreshTopology', 'Refresh topology')}
        title={tr('overviewTopology.refreshTopology', 'Refresh topology')}
        disabled={refreshing}
        onclick={onRefresh}
      >
        <span class="topo-refresh-ic" class:spinning={refreshing}>
          <Icon name="i-refresh" size={14} />
        </span>
        {tr('common.refresh', 'Refresh')}
      </button>
    </div>
  </div>
  <div class="mapwrap">
    <svg
      class="topo"
      viewBox="0 0 {VW} {svgH}"
      role="img"
      aria-label={tr('overviewTopology.networkTopology', 'Network topology')}
    >
      <line class="link ilink" x1="400" y1="94" x2="400" y2="165" stroke-width="3.2" />
      <TopoFlow d="M400,94 L400,165" stroke="var(--accent)" width={3.2} />
      {#each topoHubs as h, i (h.key)}
        <path
          class="link"
          d={`M400,245 C400,${Y - 60} ${hubX(i, topoHubs.length)},${Y - 60} ${hubX(i, topoHubs.length)},${Y - 30}`}
          stroke={h.color}
          stroke-width="3.2"
        />
        <TopoFlow
          d={`M400,245 C400,${Y - 60} ${hubX(i, topoHubs.length)},${Y - 60} ${hubX(i, topoHubs.length)},${Y - 30}`}
          stroke={h.color}
          width={3.2}
        />
      {/each}
      {#if expandedBand === 'beacons' && expandedHubIdx >= 0}
        {#each expandedBeacons as b, i (b.ip)}
          {@const isWifiBackhaul = b.backhaul === 'wireless'}
          <path
            class="link"
            d={devPaths[i] ?? ''}
            stroke={!b.reachable ? 'var(--line-strong)' : isWifiBackhaul ? 'var(--band-24)' : 'var(--band-wired)'}
            stroke-width="2.6"
            stroke-dasharray={isWifiBackhaul ? '6 4' : undefined}
            opacity="0.85"
          />
          {#if b.reachable}
            <TopoFlow d={devPaths[i] ?? ''} stroke={isWifiBackhaul ? 'var(--band-24)' : 'var(--band-wired)'} />
          {/if}
        {/each}
      {:else if expandedBand && expandedHubIdx >= 0}
        {#key expandedBand}
          {#each expandedItems as c, i (c.id)}
            <path class="link" d={devPaths[i] ?? ''} stroke={bandStroke[c.band]} stroke-width="2.6" opacity="0.8" />
            <TopoFlow d={devPaths[i] ?? ''} stroke={bandStroke[c.band]} />
          {/each}
        {/key}
      {/if}

      <g
        class="node"
        class:sel={selected === 'internet'}
        role="button"
        tabindex="0"
        onclick={() => (selected = 'internet')}
        onkeydown={(e) => onKey(e, () => (selected = 'internet'))}
      >
        <text x="400" y="22" text-anchor="middle" font-size="12">{tr('common.internet', 'Internet')}</text>
        <circle class="nbg" cx="400" cy="64" r="30" />
        <use class="inet-ic" href="#d-cloud" x="384" y="48" width="32" height="32" />
      </g>
      <g
        class="node"
        class:sel={selected === 'router'}
        role="button"
        tabindex="0"
        onclick={() => (selected = 'router')}
        onkeydown={(e) => onKey(e, () => (selected = 'router'))}
      >
        <circle class="nbg-router" cx="400" cy="205" r="40" />
        <use class="router-ic" href="#d-router" x="378" y="183" width="44" height="44" />
        <text x="454" y="209" text-anchor="start" font-size="12.5" font-weight="700">{nameShown(routerModel)}</text>
      </g>
      {#each topoHubs as h, i (h.key)}
        {@const x = hubX(i, topoHubs.length)}
        <g
          class="node"
          class:sel={expandedBand === h.key}
          role="button"
          tabindex="0"
          aria-label={`${h.label} — ${h.count}${h.key === 'beacons' ? awayText : ''}`}
          aria-pressed={expandedBand === h.key}
          onclick={() => toggleBand(h.key)}
          onkeydown={(e) => onKey(e, () => toggleBand(h.key))}
        >
          <circle class="nbg hub" cx={x} cy={Y} r="30" style="--band:{h.color}" />
          <text
            class="hub-cnt"
            {x}
            y={Y + 6}
            text-anchor="middle"
            font-size="18"
            font-weight="700"
            style="fill:{h.color}"
          >
            {$privacyHidden ? HIDDEN_COUNT : h.count}
          </text>
          <text class="nlabel" {x} y={Y + 47} text-anchor="middle" font-size="11"
            >{h.label}{h.key === 'beacons' ? awayText : ''}</text
          >
        </g>
      {/each}
      {#if expandedBand === 'beacons'}
        {#each expandedBeacons as b, i (b.ip)}
          {@const dx = devX(i, expandedBeacons.length)}
          {@const dy = devY(i, rowGap)}
          {@const bColor = !b.reachable ? 'var(--faint)' : b.mode === 'monitor' ? 'var(--warn)' : 'var(--good)'}
          <g
            class="node"
            class:sel={selected === `beacon:${b.ip}`}
            role="button"
            tabindex="0"
            aria-label={`${b.name} (${b.mode === 'monitor' ? 'Monitored AP' : 'Adopted AP'}) — ${b.reachable ? `${b.clientCount} devices` : offline}`}
            onclick={() => (selected = `beacon:${b.ip}`)}
            onkeydown={(e) => onKey(e, () => (selected = `beacon:${b.ip}`))}
          >
            <circle class="nbg" cx={dx} cy={dy} r="24" style="stroke:{bColor}" />
            <use href="#d-router" x={dx - 13} y={dy - 13} width="26" height="26" color={bColor} />
            {#if b.reachable}
              <circle cx={dx + 18} cy={dy - 17} r="10" fill="var(--accent)" />
              <text class="beacon-cnt" x={dx + 18} y={dy - 13.5} text-anchor="middle" font-size="10" font-weight="700">
                {$privacyHidden ? HIDDEN_COUNT : b.clientCount}
              </text>
            {/if}
            <text class="nlabel" x={dx} y={dy + 38} text-anchor="middle" font-size="10.5" font-weight="600">
              {nameShown(b.name)}
            </text>
            <text x={dx} y={dy + 51} text-anchor="middle" font-size="9.5" fill="var(--muted)">
              {b.mode === 'monitor'
                ? tr('overviewTopology.monitored', 'Monitored')
                : tr('overviewTopology.adopted', 'Adopted')} · {b.reachable ? beaconLinkText(b, formatPortSpeed) : offline}
            </text>
          </g>
        {/each}
      {:else if expandedBand}
        {#key expandedBand}
          {#each expandedItems as c, i (c.id)}
            {@const dx = devX(i, expandedItems.length)}
            {@const dy = devY(i, rowGap)}
            <g
              class="node"
              class:sel={$inspectedDeviceMac?.toUpperCase() === c.mac.toUpperCase()}
              role="button"
              tabindex="0"
              aria-label={c.name}
              onclick={() => inspectedDeviceMac.set(c.mac)}
              onkeydown={(e) => onKey(e, () => inspectedDeviceMac.set(c.mac))}
            >
              <circle class="nbg" cx={dx} cy={dy} r="24" />
              <use href={'#' + c.kind} x={dx - 13} y={dy - 13} width="26" height="26" color={bandStroke[c.band]} />
              <text class="nlabel" x={dx} y={dy + 38} text-anchor="middle" font-size="10.5">
                {nameShown(c.name.split(' ')[0] ?? '')}
              </text>
            </g>
          {/each}
        {/key}
      {/if}
    </svg>
    <div class="legend u-justify-center">
      <span><i class="lg u-bg-accent"></i> {tr('overviewTopology.5Ghz', '5 GHz')}</span>
      <span><i class="lg u-bg-band-24"></i> {tr('overviewTopology.24Ghz', '2.4 GHz')}</span>
      <span><i class="lg u-bg-band-wired"></i> {tr('overviewTopology.wired', 'Wired')}</span>
      {#if fleetBeacons.length}
        <span>
          <i class="lg u-bg-band-beacon"></i>
          {tr('overviewTopology.beacons', 'Beacons')}
        </span>
        <span><i class="lg lg-dash" aria-hidden="true"></i> {tr('overviewTopology.wireless', 'Wireless')}</span>
      {/if}
      <span class="u-opacity-0-8">
        {expandedBand
          ? tr('overviewTopology.tapAHubToCollapse', 'Tap a hub to collapse')
          : tr('overviewTopology.tapAHubToExpand', 'Tap a hub to expand')}
      </span>
    </div>
  </div>
</div>

<style>
  .topo-refresh-ic {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .topo-refresh-ic.spinning {
    animation: spin 0.7s linear infinite;
  }
  @media (prefers-reduced-motion: reduce) {
    .topo-refresh-ic.spinning {
      animation-duration: 1.5s;
    }
  }
</style>
