<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { getClients, type Client } from '../lib/net';
  import { loadDevices, setBlocked, getDeviceStatusBadges, type DeviceRow } from '../lib/devices';
  import { collectFleetSnapshot, apRoleClass, type FleetBeaconNode, type FleetDeviceRow } from '../lib/fleet';
  import { pauseDevice, scheduleDevice, clearDevice, WEEKDAYS } from '../lib/parental';
  import { saveBandwidthLimit, removeBandwidthLimit, validateBandwidthRate } from '../lib/bandwidth';
  import { targetOwner, type ControlTarget } from '../lib/controlPlacement';
  import {
    changeLimits, clientForOwner, deviceGate, deviceTarget, limitsAt, loadFleetControls, mergedLimits, ownersOf,
    removeDeviceLimits, type DeviceLimits, type FleetControls
  } from '../lib/fleetControls';
  import type { UbusClient } from '../lib/ubus';
  import { beaconAuthStates } from '../lib/beaconSession';
  import { nodeNameOf } from '../lib/nodeNames';
  import { signInNodeOrOpenManage } from '../lib/nodeSignIn';
  import { isIpv4 } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { session, parentalTarget, deviceConfigTick, bumpDeviceConfig, type ParentalTarget } from '../lib/stores';
  import { registerUnsavedGuard, guardNavigation, type UnsavedGuard } from '../lib/unsaved';

  const SELF: ControlTarget = { kind: 'self' };

  let clients: Client[] = [];
  let controls: FleetControls = {};
  let selfIp = '';
  let devByMac: Record<string, DeviceRow | FleetDeviceRow> = {};
  let apByMac: Record<string, string> = {};
  let apIpByMac: Record<string, string> = {};
  let fleetBeacons: FleetBeaconNode[] = [];
  let fleetSelf: { ip?: string; role?: string; mode?: string; controllerIp?: string } = {};
  let loading = true;
  let error = '';
  let busy = false;
  let devQuery = '';
  let selId = '';
  let schedEnabled = false;
  let days: string[] = [...WEEKDAYS];
  let from = '21:00';
  let to = '07:00';
  let schedOrig = '';

  let bwEnabled = false;
  let bwDown: string | number | null = '';
  let bwUp: string | number | null = '';
  let bwOrig = '';

  function consumeParentalTarget(target: ParentalTarget | null) {
    if (!target) return;
    parentalTarget.set(null);
    const mac = target.mac.toUpperCase();
    let match = clients.find((c) => c.mac.toUpperCase() === mac);
    if (!match) {
      match = {
        id: mac,
        name: target.name || mac,
        mac,
        ip: target.ip || 'offline',
        kind: target.kind || 'd-generic',
        band: '?',
        signal: 0
      };
      clients = [match, ...clients];
    }
    applySelect(match);
  }

  /** Online devices plus every offline device that still has a limit on any router. */
  function mergeKnownClients(onlineList: Client[], all: FleetControls, devs: Record<string, DeviceRow>): Client[] {
    const out = [...onlineList];
    const seen = new Set(out.map((c) => c.mac.toUpperCase()));
    for (const r of Object.values(all)) {
      for (const m of new Set([...Object.keys(r.blocks), ...Object.keys(r.parental), ...Object.keys(r.bw)])) {
        if (seen.has(m)) continue;
        seen.add(m);
        const d = devs[m];
        out.push({
          id: m,
          name: d?.name || r.bw[m]?.name || m,
          mac: m,
          ip: d?.ip || d?.reservedIp || r.bw[m]?.ip || 'offline',
          kind: d?.kind || 'd-generic',
          band: d?.band || '?',
          signal: d?.signal || 0
        });
      }
    }
    return out;
  }

  const toClient = (d: FleetDeviceRow): Client => ({
    id: d.mac, name: d.name, mac: d.mac, ip: d.ip || '—', kind: d.kind, band: d.band, signal: d.signal
  });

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
    fleetSelf = snap ? { ip: snap.gatewayIp, role: snap.meshRole, mode: snap.meshMode, controllerIp: snap.controllerIp } : {};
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
    } catch { error = 'Could not read configuration.'; }
    finally { loading = false; }
  }
  async function refresh() {
    try { await reload(); } catch { toast('Could not re-read the limits', 'error'); return; }
    if (sel) {
      syncSchedDraft(sel.mac);
      syncBwDraft(sel.mac);
    }
  }
  let mounted = false;
  let seenTick = $deviceConfigTick;
  onMount(() => {
    mounted = true;
    seenTick = $deviceConfigTick;
    void loadAll();
  });
  $: if (!loading && $parentalTarget) consumeParentalTarget($parentalTarget);
  $: if (mounted && !loading && $deviceConfigTick !== seenTick) {
    seenTick = $deviceConfigTick;
    void refresh();
  }

  function syncBwDraft(mac: string) {
    const bw = limitsAt(controls, targetOwner(deviceTarget(mac.toUpperCase(), controls, devByMac[mac.toUpperCase()], selfIp), selfIp), mac).bw ?? null;
    bwEnabled = bw ? bw.enabled : false;
    bwDown = bw?.downMbps != null ? String(bw.downMbps) : '';
    bwUp = bw?.upMbps != null ? String(bw.upMbps) : '';
    bwOrig = JSON.stringify({
      bwEnabled,
      bwDown: String(bwDown ?? '').trim(),
      bwUp: String(bwUp ?? '').trim()
    });
  }

  function syncSchedDraft(mac: string) {
    const r = limitsAt(controls, targetOwner(deviceTarget(mac.toUpperCase(), controls, devByMac[mac.toUpperCase()], selfIp), selfIp), mac).parental;
    schedEnabled = Boolean(r?.scheduled);
    if (r && r.scheduled) { days = r.days.length ? [...r.days] : [...WEEKDAYS]; from = r.from; to = r.to; }
    else { days = [...WEEKDAYS]; from = '21:00'; to = '07:00'; }
    schedOrig = JSON.stringify({ schedEnabled, days: WEEKDAYS.filter((d) => days.includes(d)), from, to });
  }

  function applySelect(c: Client) {
    selId = c.id;
    syncSchedDraft(c.mac);
    syncBwDraft(c.mac);
  }
  function select(c: Client) {
    if (c.id === selId) return;
    guardNavigation(() => applySelect(c), [parentalGuard]);
  }
  $: sel = clients.find((c) => c.id === selId) || null;
  $: selMac = sel ? sel.mac.toUpperCase() : '';
  $: selTarget = selMac ? deviceTarget(selMac, controls, devByMac[selMac], selfIp) : SELF;
  $: selOwner = targetOwner(selTarget, selfIp);
  $: selLimits = limitsAt(controls, selOwner, selMac);
  $: selRule = selLimits.parental;
  $: selBw = selLimits.bw ?? null;
  $: selGate = deviceGate(selTarget, { nodes: fleetBeacons, auth: $beaconAuthStates, nameOf: $nodeNameOf });
  $: selOwnerName = $nodeNameOf(selOwner, fleetBeacons.find((b) => b.ip === selOwner)?.name || selOwner);
  // Limits on a router that no longer forwards this device (it moved): they do nothing there now.
  $: strayOwners = selMac ? ownersOf(controls, selMac).filter((o) => o !== selOwner) : [];
  $: signInIp = selGate.ok ? '' : selGate.signInIp ?? '';
  $: canEdit = !$session.readOnly && selGate.ok;
  // Routers this page cannot read: devices they route themselves, and limits kept on them, are missing.
  $: lockedNodes = fleetBeacons.filter((b) => b.reachable && !$beaconAuthStates[b.ip]?.authenticated);
  $: schedDirty = Boolean(sel && schedOrig && JSON.stringify({
    schedEnabled,
    days: WEEKDAYS.filter((d) => days.includes(d)),
    from,
    to
  }) !== schedOrig);
  $: bwDirty = Boolean(sel && bwOrig && JSON.stringify({
    bwEnabled,
    bwDown: String(bwDown ?? '').trim(),
    bwUp: String(bwUp ?? '').trim()
  }) !== bwOrig);

  function ruleRank(l: DeviceLimits): number {
    if (l.blocked || l.parental?.paused) return 0;
    if (l.parental?.scheduled || (l.bw?.enabled && (l.bw.downMbps || l.bw.upMbps))) return 1;
    return 2;
  }
  $: mergedByMac = Object.fromEntries(clients.map((c) => [c.mac.toUpperCase(), mergedLimits(controls, c.mac)]));
  // mergedByMac has an entry for every client mac (built from the same list), so the lookups are defined.
  $: sortedClients = [...clients].sort(
    (a, b) => ruleRank(mergedByMac[a.mac.toUpperCase()]!) - ruleRank(mergedByMac[b.mac.toUpperCase()]!) || a.name.localeCompare(b.name)
  );
  $: filteredClients = !devQuery.trim()
    ? sortedClients
    : sortedClients.filter((c) => {
        const q = devQuery.trim().toLowerCase();
        return c.name.toLowerCase().includes(q) || c.ip.toLowerCase().includes(q) || c.mac.toLowerCase().includes(q);
      });

  function notifyOtherScreens() {
    seenTick = $deviceConfigTick + 1;
    bumpDeviceConfig();
  }
  function toggleDay(d: string) { days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d]; }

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
    } catch (e: any) {
      toast(e?.message ? `${failMsg}: ${e.message}` : failMsg, 'error');
      return false;
    } finally {
      notifyOtherScreens();
      await refresh();
      busy = false;
    }
  }

  const pause = () => sel && runChange(
    (c) => pauseDevice(selMac, sel!.name, selRule?.pauseIds ?? [], c),
    (l) => Boolean(l.parental?.paused), `Paused ${sel.name}`, 'Could not pause');
  const resume = () => selRule?.pauseIds.length && runChange(
    (c) => clearDevice(selRule!.pauseIds, c),
    (l) => !l.parental?.paused, 'Resumed', 'Could not resume');
  function toggleBlock() {
    if (!sel) return;
    const next = !selLimits.blocked;
    const blockId = selLimits.blockId;
    void runChange(
      (c) => setBlocked(selMac, sel!.name, next, blockId, c),
      (l) => l.blocked === next, next ? `${sel.name} blocked` : `${sel.name} unblocked`, 'Could not change block state');
  }
  async function saveSchedule(): Promise<boolean> {
    if (!sel) return false;
    if (schedEnabled) {
      if (days.length === 0) { toast('Select at least one day.', 'error'); return false; }
      if (!from || !to || from === to) { toast('From and To times must be different.', 'error'); return false; }
      const pick = WEEKDAYS.filter((d) => days.includes(d));
      return runChange(
        (c) => scheduleDevice(selMac, sel!.name, pick, from, to, selRule?.scheduleIds ?? [], c),
        (l) => Boolean(l.parental?.scheduled), 'Schedule saved', 'Could not save the schedule');
    }
    if (selRule?.scheduleIds?.length && selRule.scheduled) {
      const ids = selRule.scheduleIds;
      return runChange((c) => clearDevice(ids, c), (l) => !l.parental?.scheduled, 'Parental schedule turned off', 'Could not turn off the schedule');
    }
    return true;
  }
  function isSchedDirty(): boolean {
    return Boolean(sel && schedOrig && JSON.stringify({
      schedEnabled,
      days: WEEKDAYS.filter((d) => days.includes(d)),
      from,
      to
    }) !== schedOrig);
  }
  function isBwDirty(): boolean {
    return Boolean(sel && bwOrig && JSON.stringify({
      bwEnabled,
      bwDown: String(bwDown ?? '').trim(),
      bwUp: String(bwUp ?? '').trim()
    }) !== bwOrig);
  }

  async function saveBandwidth(): Promise<boolean> {
    if (!sel) return false;
    const dRes = validateBandwidthRate(bwDown, 'Download');
    if (!dRes.ok) { toast(dRes.error, 'error'); return false; }
    const uRes = validateBandwidthRate(bwUp, 'Upload');
    if (!uRes.ok) { toast(uRes.error, 'error'); return false; }
    if (bwEnabled && dRes.value == null && uRes.value == null) {
      toast('Enter a Download or Upload Mbps limit, or turn off Bandwidth limit.', 'error');
      return false;
    }
    const targetIp = isIpv4(sel.ip) ? sel.ip.trim() : (devByMac[selMac]?.reservedIp || selBw?.ip || '');
    if (bwEnabled && dRes.value != null && !isIpv4(targetIp)) {
      toast('Download limit requires a known or Static IPv4 address.', 'error');
      return false;
    }
    const enabled = bwEnabled;
    const limit = { mac: selMac, ip: targetIp, name: sel.name, enabled, downMbps: dRes.value, upMbps: uRes.value };
    return runChange(
      (c) => saveBandwidthLimit(limit, c),
      (l) => Boolean(l.bw) && l.bw!.enabled === enabled,
      enabled ? `Bandwidth limit saved for ${sel.name}` : `Bandwidth limit paused for ${sel.name}`,
      'Could not apply bandwidth limit');
  }

  const removeBw = () => sel && selBw && runChange(
    (c) => removeBandwidthLimit(selMac, c), (l) => !l.bw, `Bandwidth limit removed for ${sel.name}`, 'Could not remove bandwidth limit');

  const parentalGuard: UnsavedGuard = {
    label: 'Parental Controls & Bandwidth',
    isDirty: () => canEdit && (isSchedDirty() || isBwDirty()),
    save: async () => {
      if (isSchedDirty() && !(await saveSchedule())) return false;
      if (isBwDirty() && !(await saveBandwidth())) return false;
      return true;
    },
    discard: () => {
      if (schedOrig) {
        const s = JSON.parse(schedOrig);
        schedEnabled = Boolean(s.schedEnabled);
        days = s.days; from = s.from; to = s.to;
      }
      if (sel) syncBwDraft(sel.mac);
    }
  };
  onDestroy(registerUnsavedGuard(parentalGuard));
  const removeLimits = () => selRule && runChange(
    (c) => clearDevice(selRule!.ids, c), (l) => !l.parental?.ids.length, 'Limits removed', 'Could not remove limits');

  /** Clears limits left on a router that no longer forwards this device. */
  async function removeStray(owner: string) {
    if (!sel) return;
    const mac = selMac;
    busy = true;
    try {
      await removeDeviceLimits(mac, limitsAt(controls, owner, mac), clientForOwner(owner, selfIp));
      notifyOtherScreens();
      await refresh();
      toast(ownersOf(controls, mac).includes(owner) ? 'Some leftover limits could not be removed' : 'Leftover limits removed',
        ownersOf(controls, mac).includes(owner) ? 'error' : 'success');
    } catch (e: any) { toast(e?.message || 'Could not remove leftover limits', 'error'); }
    finally { busy = false; }
  }

  async function signIn(ip: string) {
    if (await signInNodeOrOpenManage(ip)) await refresh();
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>Pause a device's internet immediately or set bedtime/study-hour blocks (supports overnight schedules).</p></div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:120px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={loadAll}>Retry</button></div></div>
{:else}
  {#each lockedNodes as n (n.ip)}
    <div class="pc-note warn" role="status" style="margin:0 0 14px">
      <span>Not signed in to <b>{$nodeNameOf(n.ip, n.name)}</b>. Devices that get their own network from it, and limits kept on it, are not shown until you sign in.</span>
      {#if !$session.readOnly}
        <button class="btn sm" type="button" on:click={() => signIn(n.ip)} disabled={busy}>Sign in to {$nodeNameOf(n.ip, n.name)}</button>
      {/if}
    </div>
  {/each}
  <div class="pc-grid">
    <div class="panel">
      <div class="panel-h"><h2>Devices <span class="cnt-pill">{filteredClients.length}{#if filteredClients.length !== clients.length} / {clients.length}{/if}</span></h2></div>
      {#if clients.length > 5}
        <div style="padding:10px 14px 0">
          <input class="tsearch" style="width:100%;max-width:100%;margin:0" type="search" bind:value={devQuery} placeholder="Search device, IP, or MAC…" aria-label="Search devices" />
        </div>
      {/if}
      <div class="panel-b devlist pc-devlist">
        {#each filteredClients as c}
          {@const macKey = c.mac.toUpperCase()}
          {@const rowAp = apByMac[macKey] || ''}
          {@const merged = mergedByMac[macKey]}
          {@const rowBadges = getDeviceStatusBadges({ blocked: merged?.blocked ?? false, parental: merged?.parental ?? null, bandwidth: merged?.bw ?? null })}
          <button class="devrow2" class:sel={c.id === selId} on:click={() => select(c)}>
            <span class="ic"><Icon name={c.kind} size={18} /></span>
            <span class="dn">
              <b>{c.name}</b>
              {#if c.ip !== c.name}<small>{c.ip}</small>{/if}
              {#if rowAp || rowBadges.length}
                <span class="dev-flags">
                  {#if rowAp}
                    <span class={apRoleClass(fleetBeacons, apIpByMac[macKey], fleetSelf)}>{rowAp}</span>
                  {/if}
                  {#each rowBadges as b}
                    <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
                  {/each}
                </span>
              {/if}
            </span>
            {#if !rowBadges.length}
              <span class="statechip st-ok">Allowed</span>
            {/if}
          </button>
        {/each}
        {#if !clients.length}<p class="hint">No devices seen yet.</p>
        {:else if !filteredClients.length}<p class="hint">No devices match “{devQuery}”.</p>{/if}
      </div>
    </div>

    <div class="panel">
      <div class="panel-b">
        {#if sel}
          {@const selMacU = selMac}
          {@const flowOffloading = Boolean(controls[selOwner]?.flowOffloading)}
          {@const selAp = apByMac[selMacU] || ''}
          {@const selMerged = mergedByMac[selMacU]}
          {@const selBadges = getDeviceStatusBadges({ blocked: selMerged?.blocked ?? false, parental: selMerged?.parental ?? null, bandwidth: selMerged?.bw ?? null })}
          <div class="detail big" style="display:flex;gap:13px;align-items:center;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid var(--line-soft);margin-bottom:6px">
            <div class="devicon"><Icon name={sel.kind} size={24} /></div>
            <div style="min-width:0;flex:1 1 200px">
              <b style="font-size:15px">{sel.name}</b>
              <div class="hint mono">{sel.mac} · {sel.ip}</div>
              {#if selAp || selBadges.length}
                <div class="dev-flags">
                  {#if selAp}
                    <span class={apRoleClass(fleetBeacons, apIpByMac[selMacU], fleetSelf)}>{selAp}</span>
                  {/if}
                  {#each selBadges as b}
                    <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
                  {/each}
                </div>
              {/if}
            </div>
            {#if !$session.readOnly}
              {@const selBlocked = selLimits.blocked}
              <div class="pc-head-btns">
                {#if selRule?.paused}
                  <button class="btn" on:click={resume} disabled={busy || !canEdit}><Icon name="i-play" size={14} /> Resume Internet</button>
                {:else}
                  <button class="btn primary" on:click={pause} disabled={busy || !canEdit}><Icon name="i-pause" size={14} /> Pause Internet</button>
                {/if}
                <button class="btn {selBlocked ? '' : 'danger'}" on:click={toggleBlock} disabled={busy || !canEdit}>
                  <Icon name="i-shield" size={15} /> {selBlocked ? 'Unblock Internet' : 'Block Internet'}
                </button>
              </div>
            {/if}
          </div>

          {#if !selGate.ok}
            <div class="pc-note warn" role="status">
              <span>{selGate.reason}</span>
              {#if signInIp && !$session.readOnly}
                <button class="btn sm" type="button" on:click={() => signIn(signInIp)} disabled={busy}>Sign in to {selOwnerName}</button>
              {/if}
            </div>
          {:else if selTarget.kind === 'node'}
            <p class="pc-note" role="note"><span>Limits for this device are kept on <b>{selOwnerName}</b>: that router gives it its own network, so the Gateway cannot tell it apart from other devices there.</span></p>
          {/if}
          {#each strayOwners as owner (owner)}
            {@const ownerName = $nodeNameOf(owner, fleetBeacons.find((b) => b.ip === owner)?.name || owner)}
            <div class="pc-note" role="status">
              <span>This device also has limits on <b>{ownerName}</b> that no longer apply, because it now connects through {selTarget.kind === 'self' ? 'this router' : selOwnerName}.</span>
              {#if !$session.readOnly}
                <button class="btn sm" type="button" on:click={() => removeStray(owner)} disabled={busy}>Remove them</button>
              {/if}
            </div>
          {/each}

          <div class="pc-bw-head" style="margin-top:12px">
            <div>
              <b>Parental schedule</b>
              <div class="hint" style="margin-top:2px">Block internet automatically during bedtime or study hours.</div>
            </div>
            <label class="toggle" aria-label="Enable parental schedule">
              <input type="checkbox" bind:checked={schedEnabled} disabled={!canEdit || busy} />
              <span class="track"></span><span class="knob"></span>
            </label>
          </div>

          <div class:pc-disabled={!schedEnabled} aria-disabled={!schedEnabled}>
            <div class="form-row"><div class="lbl">Blocked days<Help text="Days the block applies." /></div>
              <div class="ctl"><div class="days">{#each WEEKDAYS as d}<button class="day" class:on={days.includes(d)} on:click={() => toggleDay(d)} disabled={!canEdit || busy || !schedEnabled}>{d}</button>{/each}</div></div>
            </div>
            <div class="form-row"><div class="lbl">Blocked hours<Help text="Supports same-day (e.g. 14:00 to 16:00) AND overnight bedtime windows (e.g. 21:00 to 07:00)." /></div>
              <div class="ctl"><input type="time" bind:value={from} disabled={!canEdit || busy || !schedEnabled} /> <span class="hint">to</span> <input type="time" bind:value={to} disabled={!canEdit || busy || !schedEnabled} />
                {#if from > to}<span class="statechip st-sched">Overnight</span>{/if}
              </div>
            </div>
          </div>
          {#if schedEnabled && days.length === 0}<p class="hint" style="color:var(--warn);margin:4px 0 0">Select at least one day.</p>{/if}
          {#if !$session.readOnly}
            <div class="form-actions">
              {#if selRule}<button class="btn" on:click={removeLimits} disabled={busy || !canEdit}>Remove all limits</button>{/if}
              <button class="btn primary" on:click={saveSchedule} disabled={busy || !canEdit || !schedDirty || (schedEnabled && days.length === 0)}>Save schedule</button>
            </div>
          {/if}

          <div class="pc-bw">
            <div class="pc-bw-head">
              <div>
                <b>Bandwidth limit</b>
                <div class="hint" style={flowOffloading ? 'color:var(--warn);margin-top:2px' : 'margin-top:2px'}>
                  {flowOffloading
                    ? 'Software Flow Offloading is active in Firewall and may bypass this limit.'
                    : 'Software Flow Offloading may bypass this limit.'}
                </div>
              </div>
              <label class="toggle" aria-label="Enable bandwidth limit">
                <input type="checkbox" bind:checked={bwEnabled} disabled={!canEdit || busy} />
                <span class="track"></span><span class="knob"></span>
              </label>
            </div>

            <div class="pc-bw-grid" class:pc-disabled={!bwEnabled} aria-disabled={!bwEnabled}>
              <div>
                <label class="hint" for="pc-bw-down" style="display:block;margin-bottom:5px">Download (Mbps)</label>
                <input id="pc-bw-down" type="number" min="0.1" step="0.5" class="mono" bind:value={bwDown} placeholder="No limit" style="width:100%" disabled={!canEdit || busy || !bwEnabled} />
              </div>
              <div>
                <label class="hint" for="pc-bw-up" style="display:block;margin-bottom:5px">Upload (Mbps)</label>
                <input id="pc-bw-up" type="number" min="0.1" step="0.5" class="mono" bind:value={bwUp} placeholder="No limit" style="width:100%" disabled={!canEdit || busy || !bwEnabled} />
              </div>
            </div>

            {#if !$session.readOnly}
              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
                {#if selBw}
                  <button class="btn sm" style="min-width:auto;padding:0 14px" type="button" on:click={removeBw} disabled={busy || !canEdit}>Remove</button>
                {/if}
                <button class="btn sm primary" style="min-width:auto;padding:0 16px" type="button" on:click={saveBandwidth} disabled={busy || !canEdit || !bwDirty}>Save</button>
              </div>
            {/if}
          </div>
        {:else}
          <p class="hint">Select a device.</p>
        {/if}
      </div>
    </div>
  </div>

  <LuciMap maxWidth="960px" rows={[
    { what: 'Pause/resume/block internet & blocked days/hours schedules per device MAC (rules named "Parental…" / "Block:")', luci: 'Network → Firewall → Traffic Rules', config: '/etc/config/firewall' },
    { what: 'Per-device Download / Upload Mbps bandwidth limits (nftables fw4 include)', luci: 'Status → Firewall (inet fw4 chain flux_bw_forward)', config: '/etc/config/flux · /etc/nftables.d/flux-bw.nft' },
    { what: 'Devices on a Monitored AP that runs its own network: the same rules, kept on that AP', luci: "That AP's LuCI → Network → Firewall → Traffic Rules", config: '/etc/config/firewall on that AP' }
  ]} />
{/if}

<style>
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
  .pc-note.warn { border-color: var(--warn); }
  .pc-disabled {
    opacity: 0.45;
    pointer-events: none;
    transition: opacity .15s;
  }
  .pc-bw {
    margin-top: 20px;
    padding-top: 18px;
    border-top: 1px solid var(--line-soft);
  }
  .pc-bw-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;
  }
  .pc-bw-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  @media (max-width: 520px) {
    .pc-bw-grid { grid-template-columns: 1fr; }
  }
  .dev-flags {
    display: flex;
    gap: 5px;
    flex-wrap: wrap;
    margin-top: 5px;
  }
  .dev-flags .statechip {
    padding: 1px 7px;
    font-size: 11px;
  }
  .pc-devlist {
    max-height: 540px;
    overflow-y: auto;
  }
  .pc-head-btns {
    margin-left: auto;
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  @media (max-width: 900px) {
    .pc-devlist { max-height: 260px; }
  }
  @media (max-width: 600px) {
    .pc-head-btns { margin-left: 0; width: 100%; }
    .pc-head-btns .btn { flex: 1 1 140px; min-width: 0; }
  }
</style>
