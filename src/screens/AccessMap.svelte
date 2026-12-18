<script lang="ts">
  // Access Map (TO_DO item 9, read side). Nothing here writes to the router.
  import { onMount, tick } from 'svelte';
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { errorText } from '../lib/errors';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import AccessMatrix from '../components/accessMap/AccessMatrix.svelte';
  import ZonePanel from '../components/accessMap/ZonePanel.svelte';
  import PathRow from '../components/accessMap/PathRow.svelte';
  import {
    loadAccessMap,
    checkPurpose,
    INTERNET,
    ROUTER,
    PURPOSES,
    type AccessMap,
    type Purpose
  } from '../lib/accessMap';
  import { loadPurposes, savePurposes } from '../lib/accessMapView';

  let map = $state<AccessMap | null>(null);
  let loading = $state(true);
  let error = $state('');
  let selected = $state('');
  let purposes: Record<string, Purpose | undefined> = $state(loadPurposes());
  let detailEl: HTMLElement | undefined = $state();

  async function load() {
    loading = true;
    error = '';
    try {
      map = await loadAccessMap();
      if (!map.zones.some((z) => z.name === selected)) selected = map.zones[0]?.name ?? '';
    } catch (e) {
      error = errorText(e, tr('accessmap.loadFailed', 'Could not read the firewall settings from the router.'));
    } finally {
      loading = false;
    }
  }
  onMount(load);

  const zone = $derived(map?.zones.find((z) => z.name === selected));
  const rank = (id: string) => (id === INTERNET ? 0 : id === ROUTER ? 1 : 2);
  const outgoing = $derived(
    map ? map.paths.filter((p) => p.from === selected).sort((a, b) => rank(a.to) - rank(b.to)) : []
  );
  const incoming = $derived(
    map
      ? map.paths.filter((p) => p.to === selected && p.from !== selected).sort((a, b) => rank(a.from) - rank(b.from))
      : []
  );
  const mismatches = $derived(map && selected ? checkPurpose(map, selected, purposes) : []);

  function setPurpose(value: string) {
    purposes = {
      ...purposes,
      [selected]: (PURPOSES as readonly string[]).includes(value) ? (value as Purpose) : undefined
    };
    savePurposes(purposes);
  }
  async function openZone(name: string) {
    selected = name;
    await tick();
    detailEl?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>
      {tr(
        'accessmap.intro',
        'What each network can reach, and what can reach it, worked out from the firewall settings. Read-only.'
      )}
    </p>
  </div>
  <button class="btn sm" type="button" onclick={load} disabled={loading}>
    <Icon name="i-refresh" size={14} />{loading
      ? tr('common.checking', 'Checking…')
      : tr('accessmap.refresh', 'Refresh')}
  </button>
</div>

{#if loading && !map}
  <div class="panel"><div class="panel-b"><div class="skel am-skel"></div></div></div>
{:else if error}
  <div class="panel">
    <div class="panel-b am-center">
      <p class="am-err">{error}</p>
      <button class="btn primary" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else if map && !map.zones.length}
  <div class="panel">
    <div class="panel-b am-center">
      {tr('accessmap.noZones', 'The firewall has no local zones, so there is nothing to map.')}
    </div>
  </div>
{:else if map && zone}
  <div class="panel am-gap">
    <div class="panel-h">
      <h2>{tr('accessmap.gridTitle', 'Who can reach what')} <span class="cnt-pill">{map.zones.length}</span></h2>
      <span class="sub">{tr('accessmap.gridHint', 'Pick a zone to see why')}</span>
    </div>
    <div class="panel-b am-flush"><AccessMatrix {map} {selected} onselect={openZone} /></div>
  </div>

  <div bind:this={detailEl} class="am-detail">
    <div class="seg" role="tablist" aria-label={tr('accessmap.zonePicker', 'Network zone')}>
      {#each map.zones as z (z.name)}
        <button
          type="button"
          role="tab"
          aria-selected={z.name === selected}
          class:active={z.name === selected}
          onclick={() => (selected = z.name)}
        >
          {z.name}
        </button>
      {/each}
    </div>

    <ZonePanel {zone} purpose={purposes[selected]} {mismatches} onpurpose={setPurpose} />

    <div class="am-cols">
      <div class="panel">
        <div class="panel-h">
          <h2>{tr('accessmap.outgoingTitle', 'Outgoing from “{zone}”', { zone: zone.name })}</h2>
        </div>
        <div class="panel-b">
          <ul class="am-list">
            {#each outgoing as p (p.to)}
              <PathRow
                path={p}
                endpoint={p.to}
                label={p.to === selected ? tr('accessmap.inside', 'Between its own networks') : undefined}
              />
            {/each}
          </ul>
        </div>
      </div>
      <div class="panel">
        <div class="panel-h"><h2>{tr('accessmap.incomingTitle', 'Incoming to “{zone}”', { zone: zone.name })}</h2></div>
        <div class="panel-b">
          <ul class="am-list">
            {#each incoming as p (p.from)}<PathRow path={p} endpoint={p.from} />{/each}
          </ul>
        </div>
      </div>
    </div>
  </div>

  <details class="adv">
    <summary>
      <!-- one flex item: .adv summary spreads its children apart (space-between) -->
      <span class="am-sum">
        {tr('accessmap.unseenTitle', 'Not shown on this map')} <span class="cnt-pill">{map.unseen.length}</span>
      </span>
    </summary>
    <ul class="advb am-unseen">
      {#each map.unseen as u, i (i)}<li>{u}</li>{/each}
    </ul>
  </details>
{/if}

<LuciMap
  maxWidth="none"
  rows={[
    {
      what: tr('accessmap.luciRow', 'Zones, forwardings, traffic rules and port forwards behind this map'),
      luci: 'Network → Firewall'
    }
  ]}
/>

<style>
  .am-skel {
    height: 260px;
  }
  .am-center {
    text-align: center;
    padding: 32px;
  }
  .am-err {
    color: var(--crit-text);
    margin: 0 0 14px;
  }
  .am-gap {
    margin-bottom: 20px;
  }
  .am-flush {
    padding: 0;
  }
  .am-detail {
    scroll-margin-top: 16px;
    display: grid;
    gap: 20px;
  }
  .am-detail .seg {
    margin-bottom: 0;
  }
  .am-cols {
    display: grid;
    gap: 20px;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
    align-items: start;
  }
  .am-list {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .am-sum {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .am-unseen {
    margin: 0;
    padding: 4px 16px 14px 34px;
    display: grid;
    gap: 4px;
  }
</style>
