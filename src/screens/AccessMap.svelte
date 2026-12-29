<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  // Access Map (TO_DO item 9): read-only map + router-stored zone purposes & rollback-protected fixes (U-TD9c).
  import { onMount, tick } from 'svelte';
  import { tr } from '../lib/i18n';
  import { pageMeta, session, goSub, subPath } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { errorText } from '../lib/errors';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Modal from '../components/Modal.svelte';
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
    type Mismatch,
    type Purpose
  } from '../lib/accessMap';
  import {
    applyMismatchFix,
    importBrowserPurposes,
    loadZonePurposes,
    saveZonePurpose,
    type FixPlan
  } from '../lib/accessMapFix';

  let map = $state<AccessMap | null>(null);
  let loading = $state(true);
  let error = $state('');
  const selected = $derived(map?.zones.find((z) => z.name === $subPath[0])?.name ?? map?.zones[0]?.name ?? '');
  let purposes: Record<string, Purpose | undefined> = $state({});
  let busy = $state(false);
  let pendingFix = $state<{ m: Mismatch; plan: FixPlan } | null>(null);
  let detailEl: HTMLElement | undefined = $state();

  const readOnly = $derived(Boolean($session.readOnly));

  async function load() {
    loading = true;
    error = '';
    try {
      const [m, zp] = await Promise.all([loadAccessMap(), loadZonePurposes()]);
      map = m;
      purposes = zp.purposes;
      if (zp.fromBrowser && !readOnly) {
        await importBrowserPurposes(zp.purposes).catch(() => undefined);
      }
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

  async function setPurpose(value: string) {
    if (readOnly) return;
    const nextPurpose = (PURPOSES as readonly string[]).includes(value) ? (value as Purpose) : undefined;
    const prev = purposes;
    purposes = { ...purposes, [selected]: nextPurpose };
    busy = true;
    try {
      // The router is the only store once purposes live there (a browser copy would be re-imported later).
      await saveZonePurpose(selected, nextPurpose);
    } catch (e) {
      purposes = prev;
      toast(errorText(e, tr('accessmap.savePurposeFailed', 'Could not save network purpose on the router.')), 'error');
    } finally {
      busy = false;
    }
  }

  async function confirmFix() {
    const f = pendingFix;
    if (!f || readOnly) return;
    busy = true;
    try {
      const r = await applyMismatchFix(f.m, f.plan);
      pendingFix = null;
      toast(
        r.applied
          ? tr('accessmap.fixApplied', 'Applied fix and updated the Access Map.')
          : tr('accessmap.fixNothing', 'The router already has these settings: nothing was changed.'),
        r.applied ? 'success' : 'info'
      );
      await load();
    } catch (e) {
      pendingFix = null;
      toast(errorText(e, tr('accessmap.fixFailed', 'Could not apply this firewall fix.')), 'error');
    } finally {
      busy = false;
    }
  }
  async function openZone(name: string) {
    if (name !== selected) goSub([name]);
    await tick();
    detailEl?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
</script>

<div class="page-head">
  <div>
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
    <div class="seg" use:tabStrip role="tablist" aria-label={tr('accessmap.zonePicker', 'Network zone')}>
      {#each map.zones as z (z.name)}
        <button
          type="button"
          role="tab"
          aria-selected={z.name === selected}
          class:active={z.name === selected}
          onclick={() => z.name !== selected && goSub([z.name])}
        >
          {z.name}
        </button>
      {/each}
    </div>

    <ZonePanel
      {zone}
      purpose={purposes[selected]}
      {mismatches}
      {readOnly}
      {busy}
      onpurpose={setPurpose}
      onfix={(m, plan) => (pendingFix = { m, plan })}
    />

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

<Modal
  open={pendingFix !== null}
  title={pendingFix?.plan.label ?? tr('accessmap.fixTitle', 'Apply fix?')}
  message={pendingFix?.plan.detail ?? ''}
  confirmLabel={tr('accessmap.applyFix', 'Apply fix')}
  cancelLabel={tr('common.cancel', 'Cancel')}
  {busy}
  onConfirm={confirmFix}
  onCancel={() => (pendingFix = null)}
>
  {#if pendingFix}
    <ul class="am-steps">
      {#each pendingFix.plan.steps as step, i (i)}<li>{step}</li>{/each}
    </ul>
  {/if}
</Modal>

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
  .am-steps {
    margin: 0 0 14px;
    padding-left: 20px;
    display: grid;
    gap: 4px;
    font-size: 13px;
    color: var(--ink-dim);
  }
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
    display: grid;
    /* The longest name sets its column, so every state starts at the same place. */
    grid-template-columns: auto fit-content(60%) minmax(0, 1fr);
    column-gap: 12px;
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
