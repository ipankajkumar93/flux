<script lang="ts">
  import { EXAMPLE } from '../lib/defaults';
  import { onDestroy } from 'svelte';
  import Icon from './Icon.svelte';
  import Modal from './Modal.svelte';
  import { inspectedDeviceMac, parentalTarget, bumpDeviceConfig, go, session } from '../lib/stores';
  import { bandName, bandClass } from '../lib/net';
  import {
    loadDevices, reserveIp, removeReservation, renameDevice, setBlocked, wake, kickClient,
    getDeviceStatusBadges, type DeviceRow
  } from '../lib/devices';
  import { collectFleetSnapshot, apRoleClass, type FleetBeaconNode, type FleetDeviceRow } from '../lib/fleet';
  import { beaconAuthStates } from '../lib/beaconSession';
  import { saveBandwidthLimit, removeBandwidthLimit, validateBandwidthRate, type BandwidthLimit } from '../lib/bandwidth';
  import { pauseDevice, scheduleDevice, clearDevice, WEEKDAYS, type ParentalRule } from '../lib/parental';
  import { targetOwner, type ControlTarget } from '../lib/controlPlacement';
  import {
    changeLimits, clientForAp, clientForTarget, deviceGate, deviceTarget, limitsAt, loadFleetControls, offlineReservationRow, withNodeReservations,
    type DeviceLimits, type FleetControls
  } from '../lib/fleetControls';
  import { nodeNameOf } from '../lib/nodeNames';
  import { signInNodeOrOpenManage } from '../lib/nodeSignIn';
  import type { UbusClient } from '../lib/ubus';
  import { isIpv4 } from '../lib/validate';
  import { t } from '../lib/i18n';
  import { failText, toast } from '../lib/toast';

  const DAY_PILLS = [
    { id: 'Sun', label: 'Su' },
    { id: 'Mon', label: 'Mo' },
    { id: 'Tue', label: 'Tu' },
    { id: 'Wed', label: 'We' },
    { id: 'Thu', label: 'Th' },
    { id: 'Fri', label: 'Fr' },
    { id: 'Sat', label: 'Sa' }
  ] as const;

  let row: FleetDeviceRow | null = null;
  let fleetBeacons: FleetBeaconNode[] = [];
  let gatewayIp = '';
  let fleetSelf: { ip?: string; role?: string; mode?: string; controllerIp?: string } = {};
  let loading = false;
  let busy = false;
  let draftName = '';
  let draftIp = '';
  let confirmUnreserve = false;
  let controls: FleetControls = {};
  let target: ControlTarget = { kind: 'self' };
  let limits: DeviceLimits = { blocked: false, blockId: null, parental: undefined, bw: undefined };

  // Bandwidth limit state
  let bwRule: BandwidthLimit | null = null;
  let flowOffloading = false;
  let bwEnabled = false;
  let bwDown: string | number | null = '';
  let bwUp: string | number | null = '';
  let bwOrig = '';

  // Parental schedule state
  let pRule: ParentalRule | null = null;
  let pSchedEnabled = false;
  let pDays: string[] = [...WEEKDAYS];
  let pFrom = '21:00';
  let pTo = '07:00';
  let pOrig = '';

  $: bwDirty = bwOrig !== '' && JSON.stringify({
    bwEnabled,
    bwDown: String(bwDown ?? '').trim(),
    bwUp: String(bwUp ?? '').trim()
  }) !== bwOrig;
  $: pDirty = pOrig !== '' && JSON.stringify({
    pSchedEnabled,
    pDays: WEEKDAYS.filter((d) => pDays.includes(d)),
    pFrom,
    pTo
  }) !== pOrig;

  $: if ($inspectedDeviceMac) {
    void loadTarget($inspectedDeviceMac);
  } else {
    row = null;
  }

  async function loadTarget(mac: string) {
    loading = true;
    confirmUnreserve = false;
    try {
      const normMac = mac.toUpperCase();
      const [snap, list] = await Promise.all([
        collectFleetSnapshot().catch(() => null),
        loadDevices().catch(() => [] as DeviceRow[])
      ]);
      gatewayIp = snap?.gatewayIp || '';
      controls = await loadFleetControls(gatewayIp, snap?.beacons ?? []).catch(() => ({}));
      fleetBeacons = snap?.beacons ?? [];
      fleetSelf = {
        ...(snap?.gatewayIp !== undefined ? { ip: snap.gatewayIp } : {}),
        ...(snap?.meshRole !== undefined ? { role: snap.meshRole } : {}),
        ...(snap?.meshMode !== undefined ? { mode: snap.meshMode } : {}),
        ...(snap?.controllerIp !== undefined ? { controllerIp: snap.controllerIp } : {})
      };
      const fleetRow = snap?.devices.find((d) => d.mac.toUpperCase() === normMac) ?? null;
      const baseRow = list.find((d) => d.mac.toUpperCase() === normMac) ?? null;
      if (fleetRow) {
        row = {
          ...fleetRow,
          name: baseRow?.name || fleetRow.name,
          reservedIp: baseRow?.reservedIp ?? fleetRow.reservedIp,
          reserveId: baseRow?.reserveId ?? fleetRow.reserveId
        };
      } else if (baseRow) {
        row = {
          ...baseRow,
          apIp: baseRow.online ? (snap?.gatewayIp || '') : 'offline',
          apName: baseRow.online ? (snap?.selfLabel || 'Router') : 'Offline',
          vlanId: '—',
          portLabel: '',
          linkSpeedMbps: null,
          downMbps: null,
          upMbps: null,
          rxBytes: null,
          txBytes: null,
          controlAt: { kind: 'self' }
        };
      } else {
        // Known only from a Monitored AP's reservation (offline): show and edit it there.
        const res = Object.values(controls).find((r) => r.owner !== gatewayIp && r.reservations?.[normMac]);
        // find() above only matches a controls entry whose reservations[normMac] is truthy.
        row = res ? offlineReservationRow(res.reservations[normMac]!, res.owner) : null;
      }
      // A device a Monitored AP routes takes its static IP + name from that AP's DHCP.
      if (row) row = withNodeReservations([row], controls, gatewayIp)[0] ?? null;
      if (row) {
        draftName = row.name === row.mac ? '' : row.name;
        // Static reservations are IPv4 (dhcp host ip); an IPv6-only device starts with an empty field.
        draftIp = row.reservedIp || (isIpv4(row.ip) ? row.ip : '');

        target = deviceTarget(normMac, controls, row, gatewayIp);
        const owner = targetOwner(target, gatewayIp);
        limits = limitsAt(controls, owner, normMac);
        bwRule = limits.bw ?? null;
        flowOffloading = Boolean(controls[owner]?.flowOffloading);
        bwEnabled = bwRule ? bwRule.enabled : false;
        bwDown = bwRule?.downMbps != null ? String(bwRule.downMbps) : '';
        bwUp = bwRule?.upMbps != null ? String(bwRule.upMbps) : '';
        bwOrig = JSON.stringify({
          bwEnabled,
          bwDown: String(bwDown ?? '').trim(),
          bwUp: String(bwUp ?? '').trim()
        });

        pRule = limits.parental ?? null;
        pSchedEnabled = Boolean(pRule?.scheduled);
        pDays = pRule?.scheduled && pRule.days.length ? [...pRule.days] : [...WEEKDAYS];
        pFrom = pRule?.scheduled ? pRule.from : '21:00';
        pTo = pRule?.scheduled ? pRule.to : '07:00';
        pOrig = JSON.stringify({
          pSchedEnabled,
          pDays: WEEKDAYS.filter((d) => pDays.includes(d)),
          pFrom,
          pTo
        });
      }
    } catch {
      row = null;
    } finally {
      loading = false;
    }
  }

  function close() {
    inspectedDeviceMac.set(null);
  }
  function onKey(e: KeyboardEvent) {
    if ($inspectedDeviceMac && e.key === 'Escape') close();
  }
  if (typeof window !== 'undefined') window.addEventListener('keydown', onKey);
  onDestroy(() => {
    if (typeof window !== 'undefined') window.removeEventListener('keydown', onKey);
  });

  /** Runs a DHCP-reservation change (name / static IP) on the router that hands out this device's address. */
  async function onDeviceRouter(change: (client: UbusClient) => Promise<void>, okMsg: string, failMsg: string, info = false) {
    if (!row) return;
    if (!gate.ok) { toast(gate.reason, 'error'); return; }
    const mac = row.mac;
    busy = true;
    try {
      await change(clientForTarget(target));
      toast(okMsg, info ? 'info' : 'success');
      bumpDeviceConfig();
      await loadTarget(mac);
    } catch (e) { toast(failText(failMsg, e), 'error'); }
    finally { busy = false; }
  }
  function doRename() {
    if (!row) return;
    const { mac, reserveId } = row;
    const name = draftName;
    void onDeviceRouter((c) => renameDevice(mac, name, reserveId, c), 'Device renamed', 'Could not rename device');
  }
  function doReserve() {
    if (!row) return;
    if (!isIpv4(draftIp)) { toast('Enter a valid IPv4 address', 'error'); return; }
    const { mac, name, reserveId } = row;
    const ip = draftIp.trim();
    void onDeviceRouter((c) => reserveIp(mac, ip, name, reserveId, c), `Static IP ${ip} saved`, 'Could not save static IP');
  }
  function doUnreserve() {
    if (!row?.reserveId) return;
    const id = row.reserveId;
    void onDeviceRouter((c) => removeReservation(id, c), 'Static IP removed', 'Could not remove static IP', true);
  }

  /** One change on the router that owns this device's limits; success only once it is re-read there. */
  async function runChange(
    change: (client: UbusClient) => Promise<void>,
    applied: (l: DeviceLimits) => boolean,
    okMsg: string,
    failMsg: string
  ) {
    if (!row || !gate.ok) return;
    const mac = row.mac;
    busy = true;
    try {
      await changeLimits(target, gatewayIp, mac.toUpperCase(), change, applied);
      toast(okMsg);
    } catch (e: any) {
      toast(e?.message ? `${failMsg}: ${e.message}` : failMsg, 'error');
    } finally {
      bumpDeviceConfig();
      await loadTarget(mac);
      busy = false;
    }
  }

  function doSaveBw() {
    if (!row) return;
    const dRes = validateBandwidthRate(bwDown, 'Download');
    if (!dRes.ok) { toast(dRes.error, 'error'); return; }
    const uRes = validateBandwidthRate(bwUp, 'Upload');
    if (!uRes.ok) { toast(uRes.error, 'error'); return; }
    if (bwEnabled && dRes.value == null && uRes.value == null) {
      toast('Enter a Download or Upload Mbps limit, or turn off Bandwidth limit.', 'error');
      return;
    }
    // Keyed on the static reservation only: a DHCP lease can move to another device (C-66).
    const targetIp = (row.reservedIp || '').trim();
    if (bwEnabled && dRes.value != null && !isIpv4(targetIp)) {
      toast(t('devices.bw.needReservation', {}, 'A download limit needs a static IP reservation for this device. Reserve its IP address first.'), 'error');
      return;
    }
    const enabled = bwEnabled;
    const limit = { mac: row.mac, ip: targetIp, name: row.name, enabled, downMbps: dRes.value, upMbps: uRes.value };
    void runChange((c) => saveBandwidthLimit(limit, c), (l) => l.bw?.enabled === enabled,
      enabled ? `Bandwidth limit saved for ${row.name}` : `Bandwidth limit paused for ${row.name}`, 'Could not apply bandwidth limit');
  }

  function doRemoveBw() {
    if (!row || !bwRule) return;
    const mac = row.mac;
    void runChange((c) => removeBandwidthLimit(mac, c), (l) => !l.bw, `Bandwidth limit removed for ${row.name}`, 'Could not remove bandwidth limit');
  }

  function toggleDay(dayId: string) {
    pDays = pDays.includes(dayId) ? pDays.filter((d) => d !== dayId) : [...pDays, dayId];
  }

  function doPauseParental() {
    if (!row) return;
    const { mac, name } = row;
    const ids = pRule?.pauseIds ?? [];
    void runChange((c) => pauseDevice(mac, name, ids, c), (l) => Boolean(l.parental?.paused), `Paused internet for ${name}`, 'Could not pause device internet');
  }

  function doResumeParental() {
    if (!row || !pRule?.pauseIds?.length) return;
    const ids = pRule.pauseIds;
    void runChange((c) => clearDevice(ids, c), (l) => !l.parental?.paused, `Resumed internet for ${row.name}`, 'Could not resume device internet');
  }

  function doSaveParental() {
    if (!row) return;
    const { mac, name } = row;
    if (pSchedEnabled) {
      if (!pDays.length) { toast('Select at least one day.', 'error'); return; }
      if (!pFrom || !pTo || pFrom === pTo) { toast('From and Until times must be set and different.', 'error'); return; }
      const days = WEEKDAYS.filter((d) => pDays.includes(d));
      const [from, to, ids] = [pFrom, pTo, pRule?.scheduleIds ?? []];
      void runChange((c) => scheduleDevice(mac, name, days, from, to, ids, c), (l) => Boolean(l.parental?.scheduled),
        `Parental schedule saved for ${name}`, 'Could not save parental schedule');
    } else if (pRule?.scheduleIds?.length && pRule.scheduled) {
      const ids = pRule.scheduleIds;
      void runChange((c) => clearDevice(ids, c), (l) => !l.parental?.scheduled, `Parental schedule disabled for ${name}`, 'Could not turn off parental schedule');
    }
  }

  function toggleBlock() {
    if (!row) return;
    const { mac, name } = row;
    const next = !limits.blocked;
    const blockId = limits.blockId;
    void runChange((c) => setBlocked(mac, name, next, blockId, c), (l) => l.blocked === next,
      next ? `${name} blocked` : `${name} unblocked`, 'Could not change block state');
  }

  async function signIn(ip: string) {
    if (await signInNodeOrOpenManage(ip) && row) await loadTarget(row.mac);
  }
  $: gate = deviceGate(target, { nodes: fleetBeacons, auth: $beaconAuthStates, nameOf: $nodeNameOf });
  $: signInIp = gate.ok ? '' : gate.signInIp ?? '';
  $: canEdit = !$session.readOnly && gate.ok;
  async function doKick() {
    if (!row?.ifname) return;
    busy = true;
    try {
      await kickClient(row.ifname, row.mac, clientForAp(row.apIp, gatewayIp));
      toast(`Disconnected ${row.name} from Wi-Fi`);
      await loadTarget(row.mac);
    } catch { toast('Could not disconnect Wi-Fi client', 'error'); }
    finally { busy = false; }
  }
  async function doWake() {
    if (!row) return;
    busy = true;
    try {
      await wake(row.mac);
      toast(`Wake signal sent to ${row.name}`);
    } catch { toast('Could not wake device — install etherwake', 'error'); }
    finally { busy = false; }
  }
</script>

{#if $inspectedDeviceMac}
  <div class="drawer-back" role="presentation" on:click={(e) => { if (e.target === e.currentTarget) close(); }}>
    <div class="drawer" role="dialog" aria-modal="true" aria-label="Device details">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px">
        <b style="font-size:16px">Device Inspector</b>
        <button class="btn icon-only ghost" type="button" on:click={close} aria-label="Close drawer"><Icon name="i-x" size={16} /></button>
      </div>

      {#if loading && !row}
        <div class="skel" style="height:56px"></div>
        <div class="skel" style="height:140px"></div>
      {:else if !row}
        <p class="hint">Device details not found.</p>
      {:else}
        {@const statusBadges = getDeviceStatusBadges({ blocked: limits.blocked, parental: pRule, bandwidth: bwRule })}
        <div style="display:flex;gap:12px;align-items:center;padding-bottom:14px;border-bottom:1px solid var(--line-soft)">
          <div class="devicon"><Icon name={row.kind} size={24} /></div>
          <div style="min-width:0;flex:1">
            <b style="font-size:15px;display:block;overflow:hidden;text-overflow:ellipsis">{row.name}</b>
            <div class="hint mono">{row.mac}</div>
            <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px">
              {#if row.apName}
                <span class={apRoleClass(fleetBeacons, row.apIp, fleetSelf)}>{row.apName}</span>
              {/if}
              {#each statusBadges as b}
                <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
              {/each}
            </div>
          </div>
          <span class="statechip {row.online ? 'st-ok' : 'st-sched'}" style="margin-left:auto;align-self:flex-start">{row.online ? 'Online' : 'Offline'}</span>
        </div>

        <div>
          <div class="kv"><span class="l">AP / Node</span><span class="r"><span class={apRoleClass(fleetBeacons, row.apIp, fleetSelf)}>{row.apName || 'Gateway'}</span></span></div>
          <div class="kv"><span class="l">IP address</span><span class="r">{row.ip || '—'}</span></div>
          <div class="kv"><span class="l">Connection</span><span class="r"><span class="bandchip {bandClass[row.band]}">{bandName[row.band]}</span></span></div>
          {#if row.signalDbm != null}
            <div class="kv"><span class="l">Signal strength</span><span class="r">{row.signalDbm} dBm</span></div>
          {/if}
          {#if row.ifname}
            <div class="kv"><span class="l">Wi-Fi radio iface</span><span class="r">{row.ifname}</span></div>
          {/if}
          {#if row.portLabel}
            <div class="kv"><span class="l">Switch port</span><span class="r mono">{row.portLabel}</span></div>
          {/if}
          {#if row.vlanId && row.vlanId !== '—'}
            <div class="kv"><span class="l">VLAN</span><span class="r mono">{row.vlanId}</span></div>
          {/if}
          <div class="kv"><span class="l">Static IP</span><span class="r">{row.reservedIp || 'Dynamic (DHCP)'}</span></div>
          {#if limits.blocked}
            <div class="kv"><span class="l">Internet access</span><span class="r"><span class="statechip st-paused">Blocked</span></span></div>
          {/if}
          {#if bwRule?.enabled && (bwRule.downMbps || bwRule.upMbps)}
            <div class="kv"><span class="l">Bandwidth limit</span><span class="r mono">{bwRule.downMbps ? `↓ ${bwRule.downMbps} Mbps` : '↓ ∞'} · {bwRule.upMbps ? `↑ ${bwRule.upMbps} Mbps` : '↑ ∞'}</span></div>
          {/if}
          {#if pRule?.paused}
            <div class="kv"><span class="l">Internet status</span><span class="r"><span class="statechip st-paused">Paused</span></span></div>
          {/if}
          {#if pRule?.scheduled}
            <div class="kv"><span class="l">Parental schedule</span><span class="r"><span class="statechip st-sched">{pRule.from}–{pRule.to}</span></span></div>
          {/if}
        </div>

        {#if !$session.readOnly}
          {#if !gate.ok}
            <div class="dr-note" role="status">
              <span>{gate.reason}</span>
              {#if signInIp}
                <button class="btn sm" type="button" on:click={() => signIn(signInIp)} disabled={busy}>Sign in</button>
              {/if}
            </div>
          {:else if target.kind === 'node'}
            <p class="dr-note" role="note"><span>Its name, static IP and limits are kept on <b>{$nodeNameOf(target.ip, target.ip)}</b>: that router gives it its network.</span></p>
          {/if}

          <div class="panel" style="box-shadow:none">
            <div class="panel-b" style="padding:14px;display:grid;gap:12px">
              <div>
                <label class="hint" for="dr-name" style="display:block;margin-bottom:5px">Friendly name</label>
                <div style="display:flex;gap:6px">
                  <input id="dr-name" type="text" bind:value={draftName} placeholder="Device name" style="flex:1;min-width:0" on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void doRename(); } }} />
                  <button class="btn sm" type="button" on:click={doRename} disabled={busy || !gate.ok}>Save</button>
                </div>
              </div>

              <div>
                <label class="hint" for="dr-ip" style="display:block;margin-bottom:5px">Static IP address</label>
                <div style="display:flex;gap:6px">
                  <input id="dr-ip" type="text" class="mono" bind:value={draftIp} placeholder={EXAMPLE.hostIp} style="flex:1;min-width:0" on:keydown={(e) => { if (e.key === 'Enter' && draftIp.trim() !== (row?.reservedIp || '')) { e.preventDefault(); void doReserve(); } }} />
                  <button class="btn sm primary" style="min-width:auto;padding:0 12px" type="button" on:click={doReserve} disabled={busy || !gate.ok || draftIp.trim() === (row.reservedIp || '')}>Save</button>
                </div>
                {#if row.reserveId}
                  <button class="btn sm danger" style="width:100%;margin-top:8px" type="button" on:click={() => (confirmUnreserve = true)} disabled={busy || !gate.ok}>
                    Delete static IP ({row.reservedIp})
                  </button>
                {/if}
              </div>
            </div>
          </div>

          <!-- Bandwidth limit -->
          <div class="panel" style="box-shadow:none">
            <div class="panel-b" style="padding:14px;display:grid;gap:10px">
              <div class="dr-head">
                <span style="font-weight:600;font-size:14.5px">Bandwidth limit</span>
                <label class="toggle" aria-label="Enable bandwidth limit">
                  <input type="checkbox" bind:checked={bwEnabled} disabled={busy || !canEdit} />
                  <span class="track"></span><span class="knob"></span>
                </label>
              </div>
              <div class="hint" style={flowOffloading ? 'color:var(--warn)' : ''}>
                {flowOffloading
                  ? 'Software Flow Offloading is active in Firewall and may bypass this limit.'
                  : 'Software Flow Offloading may bypass this limit.'}
              </div>
              <div class="dr-grid2" class:dr-disabled={!bwEnabled} aria-disabled={!bwEnabled}>
                <div>
                  <label class="hint" for="dr-bw-down" style="display:block;margin-bottom:5px">Download (Mbps)</label>
                  <input id="dr-bw-down" type="number" min="0.1" step="0.5" class="mono" bind:value={bwDown} placeholder="No limit" style="width:100%" disabled={busy || !canEdit || !bwEnabled} />
                </div>
                <div>
                  <label class="hint" for="dr-bw-up" style="display:block;margin-bottom:5px">Upload (Mbps)</label>
                  <input id="dr-bw-up" type="number" min="0.1" step="0.5" class="mono" bind:value={bwUp} placeholder="No limit" style="width:100%" disabled={busy || !canEdit || !bwEnabled} />
                </div>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:2px">
                {#if bwRule}
                  <button class="btn sm" style="min-width:auto;padding:0 14px" type="button" on:click={doRemoveBw} disabled={busy || !canEdit}>Remove</button>
                {/if}
                <button class="btn sm primary" style="min-width:auto;padding:0 16px" type="button" on:click={doSaveBw} disabled={busy || !canEdit || !bwDirty}>Save</button>
              </div>
            </div>
          </div>

          <!-- Parental schedule & pause -->
          <div class="panel" style="box-shadow:none">
            <div class="panel-b" style="padding:14px;display:grid;gap:10px">
              <div class="dr-head">
                <span style="display:inline-flex;align-items:center;gap:7px;font-weight:600;font-size:14.5px">
                  <Icon name="i-clock" size={16} /> Parental schedule
                </span>
                <label class="toggle" aria-label="Enable parental schedule">
                  <input type="checkbox" bind:checked={pSchedEnabled} disabled={busy || !canEdit} />
                  <span class="track"></span><span class="knob"></span>
                </label>
              </div>

              <div class="dr-days" class:dr-disabled={!pSchedEnabled} role="group" aria-label="Parental schedule days">
                {#each DAY_PILLS as d}
                  <button
                    type="button"
                    class="dr-day"
                    class:on={pDays.includes(d.id)}
                    aria-pressed={pDays.includes(d.id)}
                    disabled={busy || !canEdit || !pSchedEnabled}
                    on:click={() => toggleDay(d.id)}
                  >{d.label}</button>
                {/each}
              </div>

              <div class="dr-grid2" class:dr-disabled={!pSchedEnabled} aria-disabled={!pSchedEnabled}>
                <div>
                  <label class="hint" for="dr-p-from" style="display:block;margin-bottom:5px">From</label>
                  <input id="dr-p-from" type="time" bind:value={pFrom} style="width:100%" disabled={busy || !canEdit || !pSchedEnabled} />
                </div>
                <div>
                  <label class="hint" for="dr-p-to" style="display:block;margin-bottom:5px">Until</label>
                  <input id="dr-p-to" type="time" bind:value={pTo} style="width:100%" disabled={busy || !canEdit || !pSchedEnabled} />
                </div>
              </div>

              <div class="hint" style="line-height:1.45">
                {#if pRule?.paused}
                  <span style="color:var(--crit);font-weight:600">Internet is currently paused</span> for this device.{pRule?.scheduled ? ` Saved schedule (${pRule.from}–${pRule.to}) stays active when resumed.` : ''}
                {:else}
                  No internet during the selected window (router local time). Pause Internet blocks immediately while preserving your schedule.
                {/if}
              </div>

              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:2px">
                <button class="btn sm primary" style="min-width:auto;padding:0 16px" type="button" on:click={doSaveParental} disabled={busy || !canEdit || !pDirty}>Save</button>
              </div>
            </div>
          </div>

          <div style="display:grid;gap:8px">
            <div style="display:flex;gap:8px">
              {#if pRule?.paused}
                <button class="btn" style="flex:1;min-width:0;padding:0 10px" type="button" on:click={doResumeParental} disabled={busy || !canEdit}>
                  <Icon name="i-play" size={14} /> Resume Internet
                </button>
              {:else}
                <button class="btn primary" style="flex:1;min-width:0;padding:0 10px" type="button" on:click={doPauseParental} disabled={busy || !canEdit}>
                  <Icon name="i-pause" size={14} /> Pause Internet
                </button>
              {/if}
              <button class="btn {limits.blocked ? '' : 'danger'}" style="flex:1;min-width:0;padding:0 10px" type="button" on:click={toggleBlock} disabled={busy || !canEdit}>
                <Icon name="i-shield" size={15} /> {limits.blocked ? 'Unblock Internet' : 'Block Internet'}
              </button>
            </div>
            <button class="btn" type="button" on:click={() => {
              if (!row) return;
              const target = { mac: row.mac, name: row.name, ip: row.ip, kind: row.kind };
              close();
              parentalTarget.set(target);
              go('parental');
            }}>
              <Icon name="i-kids" size={16} /> Open Parental Controls page
            </button>
            <div style="display:flex;gap:8px">
              {#if row.ifname}
                <button class="btn danger" style="flex:1;min-width:0" type="button" on:click={doKick} disabled={busy} title="Disconnect from Wi-Fi">
                  <Icon name="i-wifi" size={15} /> Kick
                </button>
              {/if}
              <button class="btn wake" style="flex:1;min-width:0" type="button" on:click={doWake} disabled={busy} title="Wake-on-LAN">
                <Icon name="i-power" size={15} /> Wake
              </button>
            </div>
          </div>
        {/if}
      {/if}
    </div>
  </div>
{/if}

<Modal
  open={confirmUnreserve}
  title={row ? `Delete static IP for ${row.name}?` : 'Delete static IP?'}
  message={row ? `Removes static DHCP reservation ${row.reservedIp} (${row.mac}) from /etc/config/dhcp. This device stays connected and will get a dynamic DHCP IP on its next renewal.` : ''}
  confirmLabel="Delete static IP"
  danger={true}
  {busy}
  onCancel={() => (confirmUnreserve = false)}
  onConfirm={async () => { confirmUnreserve = false; await doUnreserve(); }}
/>

<style>
  .dr-note {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin: 0;
    padding: 10px 12px;
    border: 1px solid var(--warn);
    border-radius: 10px;
    background: var(--panel-2);
    font-size: 13px;
  }
  p.dr-note { border-color: var(--line-soft); }
  .dr-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .dr-grid2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .dr-days {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .dr-day {
    width: 38px;
    height: 36px;
    border-radius: 10px;
    border: 1.5px solid var(--line);
    background: var(--panel-2);
    color: var(--muted);
    font-size: 12.5px;
    font-weight: 700;
    cursor: pointer;
    transition: .14s;
  }
  .dr-day:hover:not(:disabled):not(.on) {
    border-color: var(--accent);
    background: var(--hover-bg);
    color: var(--hover-ink);
  }
  .dr-day.on {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }
  .dr-disabled {
    opacity: 0.45;
    pointer-events: none;
    transition: opacity .15s;
  }
  .dr-day:disabled {
    opacity: .55;
    cursor: not-allowed;
  }
  @media (max-width: 400px) {
    .dr-grid2 { grid-template-columns: 1fr; }
  }
</style>
