<script lang="ts">
  import { tabStrip } from '../lib/tabStrip';
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy, untrack } from 'svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import ParentalDeviceList from '../components/parental/ParentalDeviceList.svelte';
  import ParentalDeviceHead from '../components/parental/ParentalDeviceHead.svelte';
  import ParentalSchedule from '../components/parental/ParentalSchedule.svelte';
  import ParentalBandwidth from '../components/parental/ParentalBandwidth.svelte';
  import ParentalPeople from '../components/parental/ParentalPeople.svelte';
  import ParentalOnGateway from '../components/ParentalOnGateway.svelte';
  import { monitoredDhcpOff, parentalChangeAllowed } from '../lib/meshMembership';
  import { getClients, type Client } from '../lib/net';
  import { loadDevices, setBlocked, type DeviceRow } from '../lib/devices';
  import { collectFleetSnapshot, type FleetBeaconNode, type FleetDeviceRow } from '../lib/fleet';
  import { pauseDevice, scheduleDevice, clearDevice } from '../lib/parental';
  import { saveBandwidthLimit, removeBandwidthLimit } from '../lib/bandwidth';
  import { targetOwner, type ControlTarget } from '../lib/controlPlacement';
  import {
    changeLimits,
    clientForOwner,
    deviceGate,
    deviceTarget,
    limitsAt,
    loadFleetControls,
    mergedLimits,
    ownersOf,
    removeDeviceLimits,
    type DeviceLimits,
    type FleetControls
  } from '../lib/fleetControls';
  import {
    bwDraftFrom,
    bwKey,
    bwSaveCheck,
    parentalDraftFrom,
    parentalKey,
    parentalPlan,
    type BwDraft,
    type ParentalDraft
  } from '../lib/deviceDrawer';
  import {
    clientForTarget,
    filterClients,
    mergeKnownClients,
    sortClients,
    toClient
  } from '../lib/parentalView';
  import type { UbusClient } from '../lib/ubus';
  import { beaconAuthStates } from '../lib/beaconSession';
  import { nodeNameOf } from '../lib/nodeNames';
  import { signInNodeOrOpenManage } from '../lib/nodeSignIn';
  import { toast } from '../lib/toast';
  import { session, parentalTarget, deviceConfigTick, bumpDeviceConfig, type ParentalTarget } from '../lib/stores';
  import { registerUnsavedGuard, guardNavigation, type UnsavedGuard } from '../lib/unsaved';

  const SELF: ControlTarget = { kind: 'self' };

  let clients = $state<Client[]>([]);
  let controls = $state<FleetControls>({});
  let selfIp = $state('');
  let devByMac = $state<Record<string, DeviceRow | FleetDeviceRow>>({});
  let apByMac = $state<Record<string, string>>({});
  let apIpByMac = $state<Record<string, string>>({});
  let fleetBeacons = $state<FleetBeaconNode[]>([]);
  let fleetSelf = $state<{ ip?: string; role?: string; mode?: string; controllerIp?: string }>({});
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let devQuery = $state('');
  let selId = $state('');
  let pcTab = $state<'devices' | 'people'>('devices');

  // Drafts and their saved form ('' until a device is selected, so nothing is dirty before that)
  let pd = $state<ParentalDraft>(parentalDraftFrom(null));
  let pOrig = $state('');
  let pSaved: ParentalDraft = parentalDraftFrom(null);
  let bw = $state<BwDraft>(bwDraftFrom(null));
  let bwOrig = $state('');

  function consumeParentalTarget(target: ParentalTarget | null) {
    if (!target) return;
    parentalTarget.set(null);
    const r = clientForTarget(target, clients);
    clients = r.clients;
    applySelect(r.match);
  }

  /** Re-reads devices and every router's limits; throws when this router's own limits are unreadable. */
  async function reload() {
    const snap = await collectFleetSnapshot().catch(() => null);
    const [cList, devs] = snap
      ? [snap.devices.filter((d) => d.online).map(toClient), snap.devices]
      : await Promise.all([getClients().catch(() => [] as Client[]), loadDevices().catch(() => [] as DeviceRow[])]);
    selfIp = snap?.gatewayIp ?? '';
    controls = await loadFleetControls(selfIp, snap?.beacons ?? []);
    devByMac = Object.fromEntries(devs.map((d) => [d.mac.toUpperCase(), d]));
    fleetBeacons = snap?.beacons ?? [];
    fleetSelf = snap
      ? { ip: snap.gatewayIp, role: snap.meshRole, mode: snap.meshMode, controllerIp: snap.controllerIp }
      : {};
    apByMac = snap ? Object.fromEntries(snap.devices.map((d) => [d.mac.toUpperCase(), d.apName])) : {};
    apIpByMac = snap ? Object.fromEntries(snap.devices.map((d) => [d.mac.toUpperCase(), d.apIp])) : {};
    clients = mergeKnownClients(cList, controls, devByMac);
  }

  async function loadAll() {
    loading = true;
    try {
      await reload();
      if ($parentalTarget) consumeParentalTarget($parentalTarget);
      else if (!selId && clients[0]) applySelect(clients[0]);
      error = '';
    } catch {
      error = tr('parentalControls.couldNotReadConfiguration', 'Could not read configuration.');
    } finally {
      loading = false;
    }
  }
  async function refresh() {
    try {
      await reload();
    } catch {
      toast(tr('parentalControls.couldNotReReadThe', 'Could not re-read the limits'), 'error');
      return;
    }
    if (sel) syncDrafts(sel.mac);
  }
  let mounted = $state(false);
  let seenTick = $deviceConfigTick;
  onMount(() => {
    mounted = true;
    seenTick = $deviceConfigTick;
    void loadAll();
  });
  $effect(() => {
    const target = $parentalTarget;
    if (!loading && target) untrack(() => consumeParentalTarget(target));
  });
  $effect(() => {
    const tick = $deviceConfigTick;
    if (mounted && !loading && tick !== seenTick) {
      seenTick = tick;
      untrack(() => void refresh());
    }
  });

  /** Limits on the router that owns this device's limits. */
  function limitsFor(mac: string): DeviceLimits {
    const m = mac.toUpperCase();
    return limitsAt(controls, targetOwner(deviceTarget(m, controls, devByMac[m], selfIp), selfIp), mac);
  }
  function syncDrafts(mac: string) {
    const l = limitsFor(mac);
    pd = parentalDraftFrom(l.parental ?? null);
    pSaved = parentalDraftFrom(l.parental ?? null);
    pOrig = parentalKey(pd);
    bw = bwDraftFrom(l.bw ?? null);
    bwOrig = bwKey(bw);
  }

  function applySelect(c: Client) {
    selId = c.id;
    syncDrafts(c.mac);
  }
  function select(c: Client) {
    if (c.id === selId) return;
    guardNavigation(() => applySelect(c), [parentalGuard]);
  }
  const sel = $derived(clients.find((c) => c.id === selId) || null);
  const selMac = $derived(sel ? sel.mac.toUpperCase() : '');
  const selTarget = $derived(selMac ? deviceTarget(selMac, controls, devByMac[selMac], selfIp) : SELF);
  const selOwner = $derived(targetOwner(selTarget, selfIp));
  const selLimits = $derived(limitsAt(controls, selOwner, selMac));
  const selRule = $derived(selLimits.parental);
  const selBw = $derived(selLimits.bw ?? null);
  const selGate = $derived(
    deviceGate(selTarget, { nodes: fleetBeacons, auth: $beaconAuthStates, nameOf: $nodeNameOf })
  );
  const selOwnerName = $derived($nodeNameOf(selOwner, fleetBeacons.find((b) => b.ip === selOwner)?.name || selOwner));
  // Limits on a router that no longer forwards this device (it moved): they do nothing there now.
  const strayOwners = $derived(selMac ? ownersOf(controls, selMac).filter((o) => o !== selOwner) : []);
  const signInIp = $derived(selGate.ok ? '' : (selGate.signInIp ?? ''));
  const canEdit = $derived(!$session.readOnly && selGate.ok);
  // Routers this page cannot read: devices they route themselves, and limits kept on them, are missing.
  const lockedNodes = $derived(fleetBeacons.filter((b) => b.reachable && !$beaconAuthStates[b.ip]?.authenticated));
  const schedDirty = $derived(Boolean(sel && pOrig && parentalKey(pd) !== pOrig));
  const bwDirty = $derived(Boolean(sel && bwOrig && bwKey(bw) !== bwOrig));

  const mergedByMac = $derived(
    Object.fromEntries(clients.map((c) => [c.mac.toUpperCase(), mergedLimits(controls, c.mac)]))
  );
  const filteredClients = $derived(filterClients(sortClients(clients, mergedByMac), devQuery));

  function notifyOtherScreens() {
    seenTick = $deviceConfigTick + 1;
    bumpDeviceConfig();
  }

  /** One change on the router that owns the device's limits; success only once it is re-read there. */
  async function runChange(
    change: (client: UbusClient) => Promise<void>,
    applied: (l: DeviceLimits) => boolean,
    okMsg: string,
    failMsg: string
  ): Promise<boolean> {
    if (!sel || !selGate.ok) return false;
    busy = true;
    try {
      await changeLimits(selTarget, selfIp, selMac, change, applied);
      toast(okMsg);
      return true;
    } catch (e) {
      toast(e instanceof Error && e.message ? `${failMsg}: ${e.message}` : failMsg, 'error');
      return false;
    } finally {
      notifyOtherScreens();
      await refresh();
      busy = false;
    }
  }

  function pause() {
    if ($monitoredDhcpOff) return;
    if (!sel) return;
    const { name } = sel;
    const ids = selRule?.pauseIds ?? [];
    void runChange(
      (c) => pauseDevice(selMac, name, ids, c),
      (l) => Boolean(l.parental?.paused),
      `Paused ${name}`,
      'Could not pause'
    );
  }
  function resume() {
    const ids = selRule?.pauseIds;
    if (!ids?.length) return;
    void runChange(
      (c) => clearDevice(ids, c),
      (l) => !l.parental?.paused,
      'Resumed',
      'Could not resume'
    );
  }
  function toggleBlock() {
    if (!sel) return;
    const { name } = sel;
    const next = !selLimits.blocked;
    if (!parentalChangeAllowed($monitoredDhcpOff, next)) return;
    const blockId = selLimits.blockId;
    void runChange(
      (c) => setBlocked(selMac, name, next, blockId, c),
      (l) => l.blocked === next,
      next ? `${name} blocked` : `${name} unblocked`,
      'Could not change block state'
    );
  }
  async function saveSchedule(): Promise<boolean> {
    if (!sel || !parentalChangeAllowed($monitoredDhcpOff, pd.enabled)) return false;
    const { name } = sel;
    const plan = parentalPlan(pd, selRule ?? null, 'From and To times must be different.');
    if (plan.kind === 'error') {
      toast(plan.error, 'error');
      return false;
    }
    if (plan.kind === 'schedule') {
      const ids = selRule?.scheduleIds ?? [];
      return runChange(
        (c) => scheduleDevice(selMac, name, plan.days, plan.from, plan.to, ids, c),
        (l) => Boolean(l.parental?.scheduled),
        'Schedule saved',
        'Could not save the schedule'
      );
    }
    if (plan.kind === 'clear') {
      return runChange(
        (c) => clearDevice(plan.ids, c),
        (l) => !l.parental?.scheduled,
        'Parental schedule turned off',
        'Could not turn off the schedule'
      );
    }
    return true;
  }

  async function saveBandwidth(): Promise<boolean> {
    if (!sel || !parentalChangeAllowed($monitoredDhcpOff, bw.enabled)) return false;
    // Same rule as the Device Inspector: a download limit is keyed on the static reservation only (C-66).
    const chk = bwSaveCheck(bw, { mac: selMac, name: sel.name, reservedIp: devByMac[selMac]?.reservedIp ?? null });
    if (!chk.ok) {
      toast(chk.error, 'error');
      return false;
    }
    const { limit } = chk;
    return runChange(
      (c) => saveBandwidthLimit(limit, c),
      (l) => Boolean(l.bw) && l.bw?.enabled === limit.enabled,
      limit.enabled ? `Bandwidth limit saved for ${sel.name}` : `Bandwidth limit paused for ${sel.name}`,
      'Could not apply bandwidth limit'
    );
  }

  function removeBw() {
    if (!sel || !selBw) return;
    void runChange(
      (c) => removeBandwidthLimit(selMac, c),
      (l) => !l.bw,
      `Bandwidth limit removed for ${sel.name}`,
      'Could not remove bandwidth limit'
    );
  }

  const parentalGuard: UnsavedGuard = {
    label: 'Parental Controls & Bandwidth',
    isDirty: () => canEdit && (schedDirty || bwDirty),
    save: async () => {
      if (schedDirty && !(await saveSchedule())) return false;
      if (bwDirty && !(await saveBandwidth())) return false;
      return true;
    },
    discard: () => {
      if (pOrig) pd = { ...pSaved, days: [...pSaved.days] };
      if (sel) bw = bwDraftFrom(limitsFor(sel.mac).bw ?? null);
    }
  };
  onDestroy(registerUnsavedGuard(parentalGuard));
  function removeLimits() {
    const ids = selRule?.ids;
    if (!ids) return;
    void runChange(
      (c) => clearDevice(ids, c),
      (l) => !l.parental?.ids.length,
      'Limits removed',
      'Could not remove limits'
    );
  }

  /** Clears limits left on a router that no longer forwards this device. */
  async function removeStray(owner: string) {
    if (!sel) return;
    const mac = selMac;
    busy = true;
    try {
      await removeDeviceLimits(mac, limitsAt(controls, owner, mac), clientForOwner(owner, selfIp));
      notifyOtherScreens();
      await refresh();
      const left = ownersOf(controls, mac).includes(owner);
      toast(left ? 'Some leftover limits could not be removed' : 'Leftover limits removed', left ? 'error' : 'success');
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Could not remove leftover limits', 'error');
    } finally {
      busy = false;
    }
  }

  async function signIn(ip: string) {
    if (await signInNodeOrOpenManage(ip)) await refresh();
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('parentalControls.pauseADeviceSInternet', 'Pause a device\'s internet immediately or set bedtime/study-hour blocks (supports overnight schedules).')}</p>
  </div>
</div>

{#if $monitoredDhcpOff}
  <ParentalOnGateway />
{/if}

<div class="seg" use:tabStrip role="tablist" aria-label={tr('parentalControls.modeTabs', 'Parental controls view')} style="margin-bottom:16px">
  <button
    type="button"
    role="tab"
    aria-selected={pcTab === 'devices'}
    class:active={pcTab === 'devices'}
    onclick={() => (pcTab = 'devices')}
  >
    {tr('parentalControls.tabDevices', 'By device')}
  </button>
  <button
    type="button"
    role="tab"
    aria-selected={pcTab === 'people'}
    class:active={pcTab === 'people'}
    onclick={() => (pcTab = 'people')}
  >
    {tr('parentalControls.tabPeople', 'People')}
  </button>
</div>

{#if pcTab === 'people'}
  <ParentalPeople
    devices={clients
      .filter((c) => c.mac)
      .map((c) => ({ mac: c.mac, name: c.name || c.ip || c.mac }))}
  />
{:else if loading}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:120px"></div></div>
  </div>
{:else if error}
  <div class="panel">
    <div class="panel-b" style="text-align:center;padding:40px">
      <p style="color:var(--crit-text);margin:0 0 14px">{error}</p>
      <button class="btn primary" onclick={loadAll}>{tr('common.retry', 'Retry')}</button>
    </div>
  </div>
{:else}
  {#each lockedNodes as n (n.ip)}
    <div class="pc-note warn" role="status" style="margin:0 0 14px">
      <span>
        {tr('parentalControls.notSignedInTo', 'Not signed in to')} <b>{$nodeNameOf(n.ip, n.name)}</b>{tr('parentalControls.devicesThatGetTheirOwn', '. Devices that get their own network from it, and limits kept on it, are not shown until you sign in.')}
      </span>
      {#if !$session.readOnly}
        <button class="btn sm" type="button" onclick={() => signIn(n.ip)} disabled={busy}>
          {tr('parentalControls.signInTo2', 'Sign in to {v}', { v: $nodeNameOf(n.ip, n.name) })}
        </button>
      {/if}
    </div>
  {/each}
  <div class="pc-grid">
    <ParentalDeviceList
      {clients}
      filtered={filteredClients}
      {mergedByMac}
      {apByMac}
      {apIpByMac}
      {fleetBeacons}
      {fleetSelf}
      {selId}
      bind:query={devQuery}
      onSelect={select}
    />

    <div class="panel pc-detail">
      <div class="panel-b">
        {#if sel}
          <ParentalDeviceHead
            {sel}
            merged={mergedByMac[selMac]}
            apName={apByMac[selMac] || ''}
            apIp={apIpByMac[selMac]}
            {fleetBeacons}
            {fleetSelf}
            paused={Boolean(selRule?.paused)}
            blocked={selLimits.blocked}
            {busy}
            {canEdit}
            onPause={pause}
            onResume={resume}
            onToggleBlock={toggleBlock}
          />

          {#if !selGate.ok}
            <div class="pc-note warn" role="status">
              <span>{selGate.reason}</span>
              {#if signInIp && !$session.readOnly}
                <button class="btn sm" type="button" onclick={() => signIn(signInIp)} disabled={busy}>
                  {tr('parentalControls.signInTo', 'Sign in to {selOwnerName}', { selOwnerName })}
                </button>
              {/if}
            </div>
          {:else if selTarget.kind === 'node'}
            <p class="pc-note" role="note">
              <span>
                {tr('parentalControls.limitsForThisDeviceAre', 'Limits for this device are kept on')} <b>{selOwnerName}</b>{tr('parentalControls.thatRouterGivesItIts', ': that router gives it its own network, so the Gateway cannot tell it apart from other devices there.')}
              </span>
            </p>
          {/if}
          {#each strayOwners as owner (owner)}
            {@const ownerName = $nodeNameOf(owner, fleetBeacons.find((b) => b.ip === owner)?.name || owner)}
            <div class="pc-note" role="status">
              <span>
                {tr('parentalControls.thisDeviceAlsoHasLimits', 'This device also has limits on')} <b>{ownerName}</b> {tr('parentalControls.thatNoLongerApplyBecause', 'that no longer apply, because it now connects through {selOwnerName}.', { selOwnerName: selTarget.kind ===
                'self'
                  ? 'this router'
                  : selOwnerName })}
              </span>
              {#if !$session.readOnly}
                <button class="btn sm" type="button" onclick={() => removeStray(owner)} disabled={busy}>
                  {tr('parentalControls.removeThem', 'Remove them')}
                </button>
              {/if}
            </div>
          {/each}

          <ParentalSchedule
            bind:draft={pd}
            hasRule={Boolean(selRule)}
            {busy}
            {canEdit}
            dirty={schedDirty}
            onSave={() => void saveSchedule()}
            onRemoveAll={removeLimits}
          />
          <ParentalBandwidth
            bind:draft={bw}
            hasRule={Boolean(selBw)}
            flowOffloading={Boolean(controls[selOwner]?.flowOffloading)}
            {busy}
            {canEdit}
            dirty={bwDirty}
            onSave={() => void saveBandwidth()}
            onRemove={removeBw}
          />
        {:else}
          <p class="hint">{tr('parentalControls.selectADevice', 'Select a device.')}</p>
        {/if}
      </div>
    </div>
  </div>

  <LuciMap
    maxWidth="960px"
    rows={[
      {
        what: 'Pause/resume/block internet & blocked days/hours schedules per device MAC (rules named "Parental…" / "Block:")',
        luci: 'Network → Firewall → Traffic Rules',
        config: '/etc/config/firewall'
      },
      {
        what: 'People groups, timed pause, and bedtime schedules (table inet flux forward hook, priority filter - 1)',
        luci: 'Status → Firewall (inet flux chain forward)',
        config: '/etc/config/flux · /etc/config/firewall (flux_fw)'
      },
      {
        what: 'Per-device Download / Upload Mbps bandwidth limits (nftables fw4 include)',
        luci: 'Status → Firewall (inet flux chain forward)',
        config: '/etc/config/flux · /etc/config/firewall (flux_fw)'
      },
      {
        what: 'Devices on a Monitored AP that runs its own network: the same rules, kept on that AP',
        luci: "That AP's LuCI → Network → Firewall → Traffic Rules",
        config: '/etc/config/firewall on that AP'
      }
    ]}
  />
{/if}

<style>
  /* The detail card is narrow beside the device list (≈820–1200 px): stack label over control there,
     as .form-row does on phones, so the Blocked days chips never spill out of the card. */
  .pc-detail {
    container-type: inline-size;
    min-width: 0;
  }
  @container (max-width: 620px) {
    .pc-detail :global(.form-row) {
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
    }
  }
  .pc-note {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin: 12px 0 0;
    padding: 10px 12px;
    border: 1px solid var(--line-soft);
    border-radius: 10px;
    background: var(--panel-2);
    font-size: 13px;
  }
  .pc-note.warn {
    border-color: var(--warn);
  }
  /* Shared by the list, header, schedule and bandwidth parts (src/components/parental/). */
  :global(.pc-grid .pc-disabled) {
    opacity: 0.45;
    pointer-events: none;
    transition: opacity 0.15s;
  }
  :global(.pc-grid .pc-bw-head) {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
  }
  :global(.pc-grid .dev-flags) {
    display: flex;
    gap: 5px;
    flex-wrap: wrap;
    margin-top: 5px;
  }
  :global(.pc-grid .dev-flags .statechip) {
    padding: 1px 7px;
    font-size: 11px;
  }
</style>
