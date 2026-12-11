<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { getClients, type Client } from '../lib/net';
  import { loadDevices, setBlocked, getDeviceStatusBadges, type DeviceRow } from '../lib/devices';
  import { collectFleetSnapshot, apRoleClass, type FleetBeaconNode } from '../lib/fleet';
  import { loadParental, pauseDevice, scheduleDevice, clearDevice, WEEKDAYS, type ParentalRule } from '../lib/parental';
  import {
    loadBandwidthState, saveBandwidthLimit, removeBandwidthLimit, validateBandwidthRate,
    type BandwidthLimit
  } from '../lib/bandwidth';
  import { isIpv4 } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { session, parentalTarget, deviceConfigTick, bumpDeviceConfig, type ParentalTarget } from '../lib/stores';
  import { registerUnsavedGuard, guardNavigation, type UnsavedGuard } from '../lib/unsaved';

  let clients: Client[] = [];
  let rules: Record<string, ParentalRule> = {};
  let devByMac: Record<string, DeviceRow> = {};
  let apByMac: Record<string, string> = {};
  let apIpByMac: Record<string, string> = {};
  let fleetBeacons: FleetBeaconNode[] = [];
  let fleetSelf: { ip?: string; role?: string; mode?: string; controllerIp?: string } = {};
  let bwLimits: Record<string, BandwidthLimit> = {};
  let flowOffloading = false;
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

  function mergeKnownClients(
    onlineList: Client[],
    devs: DeviceRow[],
    pRules: Record<string, ParentalRule>,
    bws: Record<string, BandwidthLimit>
  ): Client[] {
    const out = [...onlineList];
    const seen = new Set(out.map((c) => c.mac.toUpperCase()));
    for (const d of devs) {
      const m = d.mac.toUpperCase();
      if (seen.has(m)) continue;
      const p = pRules[m];
      const bw = bws[m];
      if (!d.blocked && (!p || p.mode === 'off') && (!bw?.enabled || (!bw.downMbps && !bw.upMbps))) continue;
      seen.add(m);
      out.push({
        id: m,
        name: d.name || m,
        mac: m,
        ip: d.ip || d.reservedIp || 'offline',
        kind: d.kind || 'd-generic',
        band: d.band || '?',
        signal: d.signal || 0
      });
    }
    return out;
  }

  async function loadAll() {
    loading = true;
    try {
      const [cList, snap, devs, pRules, bwState] = await Promise.all([
        getClients().catch(() => [] as Client[]),
        collectFleetSnapshot().catch(() => null),
        loadDevices().catch(() => [] as DeviceRow[]),
        loadParental(),
        loadBandwidthState().catch(() => ({ limits: {} as Record<string, BandwidthLimit>, flowOffloading: false }))
      ]);
      const isAgent = snap?.meshRole === 'agent';
      const baseDevs = snap !== null ? snap.devices : isAgent ? [] : devs;
      devByMac = Object.fromEntries(baseDevs.map((d) => [d.mac.toUpperCase(), d]));
      fleetBeacons = snap?.beacons ?? [];
      fleetSelf = snap ? { ip: snap.gatewayIp, role: snap.meshRole, mode: snap.meshMode, controllerIp: snap.controllerIp } : {};
      apByMac = snap ? Object.fromEntries(snap.devices.map((d) => [d.mac.toUpperCase(), d.apName])) : {};
      apIpByMac = snap ? Object.fromEntries(snap.devices.map((d) => [d.mac.toUpperCase(), d.apIp])) : {};
      rules = pRules;
      bwLimits = bwState.limits;
      flowOffloading = bwState.flowOffloading;
      const mergedOnline: Client[] = snap !== null
        ? snap.devices.filter((d) => d.online).map((d) => ({
            id: d.mac,
            name: d.name,
            mac: d.mac,
            ip: d.ip || '—',
            kind: d.kind,
            band: d.band,
            signal: d.signal
          }))
        : cList;
      clients = mergeKnownClients(mergedOnline, baseDevs, pRules, bwState.limits);
      if ($parentalTarget) consumeParentalTarget($parentalTarget);
      else if (!selId && clients[0]) applySelect(clients[0]);
      error = '';
    } catch { error = 'Could not read configuration.'; }
    finally { loading = false; }
  }
  async function refresh() {
    const [snap, devs, pRules, bwState] = await Promise.all([
      collectFleetSnapshot().catch(() => null),
      loadDevices().catch(() => [] as DeviceRow[]),
      loadParental(),
      loadBandwidthState().catch(() => ({ limits: bwLimits, flowOffloading }))
    ]);
    const baseDevs = snap !== null ? snap.devices : devs;
    if (snap !== null) devByMac = Object.fromEntries(baseDevs.map((d) => [d.mac.toUpperCase(), d]));
    else if (baseDevs.length) devByMac = Object.fromEntries(baseDevs.map((d) => [d.mac.toUpperCase(), d]));
    if (snap) {
      fleetBeacons = snap.beacons;
      fleetSelf = { ip: snap.gatewayIp, role: snap.meshRole, mode: snap.meshMode, controllerIp: snap.controllerIp };
      apByMac = Object.fromEntries(snap.devices.map((d) => [d.mac.toUpperCase(), d.apName]));
      apIpByMac = Object.fromEntries(snap.devices.map((d) => [d.mac.toUpperCase(), d.apIp]));
    }
    rules = pRules;
    bwLimits = bwState.limits;
    flowOffloading = bwState.flowOffloading;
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
    const bw = bwLimits[mac.toUpperCase()] ?? null;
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
    const r = rules[mac.toUpperCase()];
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
  $: selRule = sel ? rules[sel.mac] : undefined;
  $: selBw = sel ? bwLimits[sel.mac.toUpperCase()] ?? null : null;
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

  function ruleRank(c: Client): number {
    const mac = c.mac.toUpperCase();
    const r = rules[mac];
    const blocked = devByMac[mac]?.blocked;
    const bw = bwLimits[mac];
    if (blocked || r?.paused) return 0;
    if (r?.scheduled || (bw?.enabled && (bw.downMbps || bw.upMbps))) return 1;
    return 2;
  }
  $: sortedClients = [...clients].sort((a, b) => ruleRank(a) - ruleRank(b) || a.name.localeCompare(b.name));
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

  async function pause() {
    if (!sel) return; busy = true;
    try { await pauseDevice(sel.mac, sel.name, selRule?.pauseIds ?? []); toast('Paused ' + sel.name); notifyOtherScreens(); await refresh(); }
    catch { toast('Could not pause', 'error'); } finally { busy = false; }
  }
  async function resume() {
    if (!selRule?.pauseIds?.length) return; busy = true;
    try { await clearDevice(selRule.pauseIds); toast('Resumed'); notifyOtherScreens(); await refresh(); }
    catch { toast('Failed', 'error'); } finally { busy = false; }
  }
  async function toggleBlock() {
    if (!sel) return;
    const dev = devByMac[sel.mac.toUpperCase()];
    const next = !dev?.blocked;
    busy = true;
    try {
      await setBlocked(sel.mac, sel.name, next, dev?.blockId ?? null);
      toast(next ? `${sel.name} blocked` : `${sel.name} unblocked`);
      notifyOtherScreens();
      await refresh();
    } catch { toast('Could not change block state', 'error'); }
    finally { busy = false; }
  }
  async function saveSchedule(): Promise<boolean> {
    if (!sel) return false;
    if (schedEnabled) {
      if (days.length === 0) { toast('Select at least one day.', 'error'); return false; }
      if (!from || !to || from === to) { toast('From and To times must be different.', 'error'); return false; }
      busy = true;
      try {
        await scheduleDevice(sel.mac, sel.name, WEEKDAYS.filter((d) => days.includes(d)), from, to, selRule?.scheduleIds ?? []);
        toast('Schedule saved');
        notifyOtherScreens();
        await refresh();
        return true;
      }
      catch { toast('Failed', 'error'); return false; } finally { busy = false; }
    } else if (selRule?.scheduleIds?.length && selRule.scheduled) {
      busy = true;
      try {
        await clearDevice(selRule.scheduleIds);
        toast('Parental schedule turned off', 'info');
        notifyOtherScreens();
        await refresh();
        return true;
      }
      catch { toast('Failed', 'error'); return false; } finally { busy = false; }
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
    const targetIp = isIpv4(sel.ip) ? sel.ip.trim() : (devByMac[sel.mac.toUpperCase()]?.reservedIp || selBw?.ip || '');
    if (bwEnabled && dRes.value != null && !isIpv4(targetIp)) {
      toast('Download limit requires a known or Static IPv4 address.', 'error');
      return false;
    }
    busy = true;
    try {
      await saveBandwidthLimit({
        mac: sel.mac,
        ip: targetIp,
        name: sel.name,
        enabled: bwEnabled,
        downMbps: dRes.value,
        upMbps: uRes.value
      });
      toast(bwEnabled ? `Bandwidth limit saved for ${sel.name}` : `Bandwidth limit paused for ${sel.name}`);
      notifyOtherScreens();
      await refresh();
      return true;
    } catch (e: any) {
      toast(e?.message || 'Could not apply bandwidth limit', 'error');
      return false;
    } finally {
      busy = false;
    }
  }

  async function removeBw() {
    if (!sel || !selBw) return;
    busy = true;
    try {
      await removeBandwidthLimit(sel.mac);
      toast(`Bandwidth limit removed for ${sel.name}`, 'info');
      notifyOtherScreens();
      await refresh();
    } catch (e: any) {
      toast(e?.message || 'Could not remove bandwidth limit', 'error');
    } finally {
      busy = false;
    }
  }

  const parentalGuard: UnsavedGuard = {
    label: 'Parental Controls & Bandwidth',
    isDirty: () => !$session.readOnly && (isSchedDirty() || isBwDirty()),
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
  async function removeLimits() {
    if (!selRule) return; busy = true;
    try { await clearDevice(selRule.ids); toast('Limits removed', 'info'); notifyOtherScreens(); await refresh(); }
    catch { toast('Failed', 'error'); } finally { busy = false; }
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">Security &amp; Firewall</div><h1>Parental Controls</h1><p>Pause a device's internet immediately or set bedtime/study-hour blocks (supports overnight schedules).</p></div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:120px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={loadAll}>Retry</button></div></div>
{:else}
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
          {@const rowBadges = getDeviceStatusBadges({ blocked: devByMac[macKey]?.blocked, parental: rules[macKey], bandwidth: bwLimits[macKey] })}
          <button class="devrow2" class:sel={c.id === selId} on:click={() => select(c)}>
            <span class="ic"><Icon name={c.kind} size={18} /></span>
            <span class="dn">
              <b>{c.name}</b>
              <small>{c.ip}</small>
              {#if rowAp || rowBadges.length}
                <span class="dev-flags">
                  {#if rowAp}
                    <span class="chip {apRoleClass(fleetBeacons, apIpByMac[macKey], fleetSelf)}" style="margin:0;font-size:11px;padding:1px 7px">{rowAp}</span>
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
          {@const selMacU = sel.mac.toUpperCase()}
          {@const selAp = apByMac[selMacU] || ''}
          {@const selBadges = getDeviceStatusBadges({ blocked: devByMac[selMacU]?.blocked, parental: selRule, bandwidth: selBw })}
          <div class="detail big" style="display:flex;gap:13px;align-items:center;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid var(--line-soft);margin-bottom:6px">
            <div class="devicon"><Icon name={sel.kind} size={24} /></div>
            <div style="min-width:0;flex:1 1 200px">
              <b style="font-size:15px">{sel.name}</b>
              <div class="hint mono">{sel.mac} · {sel.ip}</div>
              {#if selAp || selBadges.length}
                <div class="dev-flags">
                  {#if selAp}
                    <span class="chip {apRoleClass(fleetBeacons, apIpByMac[selMacU], fleetSelf)}" style="margin:0;font-size:11px;padding:2px 8px">{selAp}</span>
                  {/if}
                  {#each selBadges as b}
                    <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
                  {/each}
                </div>
              {/if}
            </div>
            {#if !$session.readOnly}
              {@const selBlocked = Boolean(devByMac[sel.mac.toUpperCase()]?.blocked)}
              <div class="pc-head-btns">
                {#if selRule?.paused}
                  <button class="btn" on:click={resume} disabled={busy}><Icon name="i-play" size={14} /> Resume Internet</button>
                {:else}
                  <button class="btn primary" on:click={pause} disabled={busy}><Icon name="i-pause" size={14} /> Pause Internet</button>
                {/if}
                <button class="btn {selBlocked ? '' : 'danger'}" on:click={toggleBlock} disabled={busy}>
                  <Icon name="i-shield" size={15} /> {selBlocked ? 'Unblock Internet' : 'Block Internet'}
                </button>
              </div>
            {/if}
          </div>

          <div class="pc-bw-head" style="margin-top:12px">
            <div>
              <b>Parental schedule</b>
              <div class="hint" style="margin-top:2px">Block internet automatically during bedtime or study hours.</div>
            </div>
            <label class="toggle" aria-label="Enable parental schedule">
              <input type="checkbox" bind:checked={schedEnabled} disabled={$session.readOnly || busy} />
              <span class="track"></span><span class="knob"></span>
            </label>
          </div>

          <div class:pc-disabled={!schedEnabled} aria-disabled={!schedEnabled}>
            <div class="form-row"><div class="lbl">Blocked days<Help text="Days the block applies." /></div>
              <div class="ctl"><div class="days">{#each WEEKDAYS as d}<button class="day" class:on={days.includes(d)} on:click={() => toggleDay(d)} disabled={$session.readOnly || busy || !schedEnabled}>{d}</button>{/each}</div></div>
            </div>
            <div class="form-row"><div class="lbl">Blocked hours<Help text="Supports same-day (e.g. 14:00 to 16:00) AND overnight bedtime windows (e.g. 21:00 to 07:00)." /></div>
              <div class="ctl"><input type="time" bind:value={from} disabled={$session.readOnly || busy || !schedEnabled} /> <span class="hint">to</span> <input type="time" bind:value={to} disabled={$session.readOnly || busy || !schedEnabled} />
                {#if from > to}<span class="statechip st-sched">Overnight</span>{/if}
              </div>
            </div>
          </div>
          {#if schedEnabled && days.length === 0}<p class="hint" style="color:var(--warn);margin:4px 0 0">Select at least one day.</p>{/if}
          {#if !$session.readOnly}
            <div class="form-actions">
              {#if selRule}<button class="btn" on:click={removeLimits} disabled={busy}>Remove all limits</button>{/if}
              <button class="btn primary" on:click={saveSchedule} disabled={busy || !schedDirty || (schedEnabled && days.length === 0)}>Save schedule</button>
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
                <input type="checkbox" bind:checked={bwEnabled} disabled={$session.readOnly || busy} />
                <span class="track"></span><span class="knob"></span>
              </label>
            </div>

            <div class="pc-bw-grid" class:pc-disabled={!bwEnabled} aria-disabled={!bwEnabled}>
              <div>
                <label class="hint" for="pc-bw-down" style="display:block;margin-bottom:5px">Download (Mbps)</label>
                <input id="pc-bw-down" type="number" min="0.1" step="0.5" class="mono" bind:value={bwDown} placeholder="No limit" style="width:100%" disabled={$session.readOnly || busy || !bwEnabled} />
              </div>
              <div>
                <label class="hint" for="pc-bw-up" style="display:block;margin-bottom:5px">Upload (Mbps)</label>
                <input id="pc-bw-up" type="number" min="0.1" step="0.5" class="mono" bind:value={bwUp} placeholder="No limit" style="width:100%" disabled={$session.readOnly || busy || !bwEnabled} />
              </div>
            </div>

            {#if !$session.readOnly}
              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
                {#if selBw}
                  <button class="btn sm" style="min-width:auto;padding:0 14px" type="button" on:click={removeBw} disabled={busy}>Remove</button>
                {/if}
                <button class="btn sm primary" style="min-width:auto;padding:0 16px" type="button" on:click={saveBandwidth} disabled={busy || !bwDirty}>Save</button>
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
    { what: 'Pause/resume/block internet & blocked days/hours schedules per device MAC', luci: 'Network → Firewall → Traffic Rules', config: '/etc/config/firewall' },
    { what: 'Per-device Download / Upload Mbps bandwidth limits (nftables fw4 include)', luci: 'Status → Firewall (inet fw4 chain flux_bw_forward)', config: '/etc/config/flux · /etc/nftables.d/flux-bw.nft' }
  ]} />
{/if}

<style>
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
