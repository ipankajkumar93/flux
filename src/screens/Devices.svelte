<script lang="ts" context="module">
  // Last good device list for this tab session: a revisit renders it instantly and refreshes in
  // the background (silent load). Cleared on logout; ignored when older than 5 minutes.
  import { EXAMPLE, OPENWRT_LAN_IP } from '../lib/defaults';
  import { registerLogoutHook as _registerLogoutHook } from '../lib/ubus';
  let devicesSnapshot: Record<string, any> | null = null;
  _registerLogoutHook(() => { devicesSnapshot = null; });
  const SNAPSHOT_MAX_AGE_MS = 5 * 60_000;
  function saveDevicesSnapshot(data: Record<string, any>) { devicesSnapshot = data; }
  function readDevicesSnapshot(): Record<string, any> | null {
    return devicesSnapshot && Date.now() - devicesSnapshot.at < SNAPSHOT_MAX_AGE_MS ? devicesSnapshot : null;
  }
</script>

<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import Modal from '../components/Modal.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { bandName, bandClass, bandStroke, formatPortSpeed } from '../lib/net';
  import { loadWireless, type WifiRadio } from '../lib/wireless';
  import {
    reserveIp, removeReservation, renameDevice, setBlocked, wake, kickClient,
    getDeviceStatusBadges, type DeviceRow
  } from '../lib/devices';
  import {
    apRoleClass,
    nodeKindOf,
    collectFleetSnapshot,
    exportFleetDevicesCsv,
    exportFleetDevicesJson,
    FLEET_DEFAULT_POLL_MS,
    formatSelfRouterLabel,
    unlockAllBeacons,
    type FleetBeaconNode,
    type FleetDeviceRow
  } from '../lib/fleet';
  import type { ParentalRule } from '../lib/parental';
  import type { BandwidthLimit } from '../lib/bandwidth';
  import {
    changeLimits, clientForAp, deviceGate, deviceRouter, deviceTarget, limitMaps, limitsAt, loadFleetControls, withNodeReservations,
    type FleetControls
  } from '../lib/fleetControls';
  import { targetOwner } from '../lib/controlPlacement';
  import { beaconAuthStates } from '../lib/beaconSession';
  import { isIpv4, isMac } from '../lib/validate';
  import {
    inspectedDeviceMac, deviceConfigTick, bumpDeviceConfig,
    pendingDevicesApFilter, session
  } from '../lib/stores';
  import { failText, toast } from '../lib/toast';
  import { nodeNameOf } from '../lib/nodeNames';

  type Filter = 'all' | 'online' | 'offline' | 'fixed' | 'parental' | 'limited' | 'blocked';
  type ConnFilter = 'all' | 'wired' | 'wireless' | '24' | '5' | '6';
  const FILTERS: [Filter, string][] = [
    ['all', 'All'], ['online', 'Online'], ['offline', 'Offline'], ['fixed', 'Static IP'], ['parental', 'Parental'], ['limited', 'Limited'], ['blocked', 'Blocked']
  ];
  const WIFI_BAND_ORDER: ('24' | '5' | '6')[] = ['24', '5', '6'];

  function handleDeviceRowClick(e: MouseEvent, mac: string) {
    const el = e.target as HTMLElement | null;
    if (el?.closest('button, input, label, select, textarea, a, .renamebox')) return;
    inspectedDeviceMac.set(mac);
  }

  let rows: FleetDeviceRow[] = [];
  let beacons: FleetBeaconNode[] = [];
  let gatewayIp = OPENWRT_LAN_IP;
  let selfLabel = 'Gateway';
  let meshRole = 'standalone';
  let meshMode = '';
  let controllerIp = '';
  let controllerLabel = '';
  let unauthenticatedIps: string[] = [];
  let radios: WifiRadio[] = [];
  let parentalByMac: Record<string, ParentalRule> = {};
  let bwByMac: Record<string, BandwidthLimit> = {};
  let controls: FleetControls = {};
  let loading = true;
  let refreshing = false;
  let error = '';
  let busy = '';
  let editing = '';
  let draftName = '';
  let query = '';
  let filter: Filter = 'all';
  let connFilters: Exclude<ConnFilter, 'all'>[] = [];
  let apFilters: string[] = [];
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let lastUpdatedAt = 0;

  let unlockModalOpen = false;
  let unlockUser = 'root';
  let unlockPass = '';
  let unlockingBeacons = false;

  let showAdd = false;
  let addMac = '';
  let addIp = '';
  let addName = '';
  let unreserveTarget: DeviceRow | null = null;

  // A poll skips while a load is running, but a reload after a save (force) must not be skipped, and only
  // the newest load may write the screen so an older poll cannot show stale rows (C-67).
  let loadSeq = 0;
  async function load(silent = false, force = false) {
    if (silent && !force && (loading || refreshing)) return;
    const seq = ++loadSeq;
    if (!silent) loading = true;
    else refreshing = true;
    try {
      const [snap, rads] = await Promise.all([
        collectFleetSnapshot(),
        loadWireless().catch(() => [] as WifiRadio[])
      ]);
      // Limits live on whichever router forwards each device (lib/controlPlacement.ts): read them all.
      controls = await loadFleetControls(snap.gatewayIp, snap.beacons).catch(() => controls);
      if (seq !== loadSeq) return;
      const maps = limitMaps(controls);
      const prevRows = rows;
      // Devices a Monitored AP routes take their static IP + name from that AP's DHCP.
      rows = withNodeReservations(snap.devices, controls, snap.gatewayIp).map((d) => {
        const row = { ...d, blocked: Boolean(maps.blockedByMac[d.mac.toUpperCase()]) };
        // A poll must not wipe a static IP the user is typing; a forced (post-save) reload takes fresh data.
        const old = force ? undefined : prevRows.find((p) => p.mac === row.mac);
        if (old && old.draftIp !== (old.reservedIp ?? old.ip) && old.reservedIp === row.reservedIp) row.draftIp = old.draftIp;
        return row;
      });
      beacons = snap.beacons;
      gatewayIp = snap.gatewayIp;
      selfLabel = snap.selfLabel;
      meshRole = snap.meshRole;
      meshMode = snap.meshMode;
      controllerIp = snap.controllerIp;
      controllerLabel = snap.controllerLabel;
      unauthenticatedIps = snap.unauthenticatedIps;
      radios = rads;
      parentalByMac = maps.parentalByMac;
      bwByMac = maps.bwByMac;
      lastUpdatedAt = Date.now();
      error = '';
      saveDevicesSnapshot({
        at: lastUpdatedAt, rows, beacons, gatewayIp, selfLabel, meshRole, meshMode, controllerIp,
        controllerLabel, unauthenticatedIps, radios, parentalByMac, bwByMac
      });
    } catch {
      if (!silent) error = 'Could not read the device list from the router.';
    } finally {
      if (!silent) loading = false;
      refreshing = false;
    }
  }

  function resetPollTimer() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void load(true);
    }, FLEET_DEFAULT_POLL_MS);
  }

  let mounted = false;
  let seenTick = $deviceConfigTick;
  onMount(() => {
    mounted = true;
    seenTick = $deviceConfigTick;
    if ($pendingDevicesApFilter) {
      apFilters = [$pendingDevicesApFilter];
      pendingDevicesApFilter.set(null);
    }
    // Instant revisit: render the session snapshot, then refresh silently.
    const sn = readDevicesSnapshot();
    if (sn) {
      ({ rows, beacons, gatewayIp, selfLabel, meshRole, meshMode, controllerIp, controllerLabel, unauthenticatedIps, radios, parentalByMac, bwByMac } = sn);
      lastUpdatedAt = sn.at;
      loading = false;
      void load(true);
    } else {
      void load();
    }
    resetPollTimer();
  });
  onDestroy(() => { clearInterval(pollTimer); });

  $: if ($pendingDevicesApFilter) {
    apFilters = [$pendingDevicesApFilter];
    pendingDevicesApFilter.set(null);
  }

  $: if (mounted && $deviceConfigTick !== seenTick) {
    seenTick = $deviceConfigTick;
    void load(true);
  }

  const isWifiBand = (b: string): b is '24' | '5' | '6' => b === '24' || b === '5' || b === '6';

  // AP names render through the shared store (renames show without waiting for the next poll).
  $: selfName = $nodeNameOf(gatewayIp, '');
  $: liveSelfLabel = selfName ? formatSelfRouterLabel(selfName, meshRole) : selfLabel;
  $: namedRows = rows.map((r) => (!r.apIp || !r.online ? r
    : { ...r, apName: r.apIp === gatewayIp ? liveSelfLabel : $nodeNameOf(r.apIp, r.apName) }));
  $: statusRows = namedRows.filter((r) => {
    const mac = r.mac.toUpperCase();
    if (filter === 'online' && !r.online) return false;
    if (filter === 'offline' && r.online) return false;
    if (filter === 'fixed' && !r.reservedIp) return false;
    if (filter === 'parental') {
      const p = parentalByMac[mac];
      if (!p || p.mode === 'off') return false;
    }
    if (filter === 'limited') {
      const bw = bwByMac[mac];
      if (!bw?.enabled || (!bw.downMbps && !bw.upMbps)) return false;
    }
    if (filter === 'blocked' && !r.blocked) return false;
    return true;
  });

  $: applicableWifiBands = (() => {
    const present = new Set<'24' | '5' | '6'>();
    for (const r of radios) {
      if (!r.disabled && isWifiBand(r.band)) present.add(r.band);
    }
    for (const d of rows) {
      if (d.online && isWifiBand(d.band)) present.add(d.band);
    }
    return WIFI_BAND_ORDER.filter((b) => present.has(b));
  })();

  $: connOptions = (() => {
    const opts: { id: ConnFilter; label: string; count: number; dot?: string }[] = [
      { id: 'all', label: 'All', count: statusRows.length },
      { id: 'wired', label: 'Wired', count: statusRows.filter((r) => r.online && r.band === 'wired').length, dot: bandStroke.wired }
    ];
    if (applicableWifiBands.length > 1) {
      opts.push({
        id: 'wireless',
        label: 'Wireless',
        count: statusRows.filter((r) => r.online && isWifiBand(r.band)).length
      });
    }
    for (const b of applicableWifiBands) {
      opts.push({
        id: b,
        label: applicableWifiBands.length === 1 ? `Wireless (${bandName[b]})` : bandName[b],
        count: statusRows.filter((r) => r.online && r.band === b).length,
        dot: bandStroke[b]
      });
    }
    return opts;
  })();

  function apRoleCls(ip: string): string {
    return apRoleClass(beacons, ip, { ip: gatewayIp, role: meshRole, mode: meshMode, controllerIp });
  }

  $: apOptions = (() => {
    const opts: { id: string; label: string; count: number; cls?: string }[] = [
      { id: 'all', label: 'All APs', count: statusRows.length }
    ];
    if (controllerIp && controllerLabel && statusRows.some((r) => r.online && r.apIp === controllerIp)) {
      opts.push({
        id: controllerIp,
        label: controllerLabel,
        count: statusRows.filter((r) => r.online && r.apIp === controllerIp).length,
        cls: 'node-gw'
      });
    }
    opts.push({
      id: gatewayIp,
      label: liveSelfLabel,
      count: statusRows.filter((r) => r.online && r.apIp === gatewayIp).length,
      cls: `node-${nodeKindOf(meshRole, meshMode)}`
    });
    for (const b of beacons) {
      opts.push({
        id: b.ip,
        label: $nodeNameOf(b.ip, b.name),
        count: statusRows.filter((r) => r.online && r.apIp === b.ip).length,
        cls: `node-${nodeKindOf('agent', b.mode)}`
      });
    }
    return opts;
  })();

  function toggleApFilter(id: string) {
    if (id === 'all') {
      apFilters = [];
      return;
    }
    apFilters = apFilters.includes(id) ? apFilters.filter((x) => x !== id) : [...apFilters, id];
  }

  function toggleConnFilter(id: ConnFilter) {
    if (id === 'all') {
      connFilters = [];
      return;
    }
    connFilters = connFilters.includes(id) ? connFilters.filter((x) => x !== id) : [...connFilters, id];
  }

  // Wait until fleet beacons have loaded before pruning unknown AP filters so deep links persist
  $: if (!loading && apFilters.length) {
    const valid = new Set(apOptions.filter((o) => o.id !== 'all').map((o) => o.id));
    const kept = apFilters.filter((id) => valid.has(id));
    if (kept.length !== apFilters.length) apFilters = kept;
  }

  $: if (filter === 'offline') {
    if (connFilters.length) connFilters = [];
  } else if (connFilters.length) {
    const valid = new Set(connOptions.filter((o) => o.id !== 'all').map((o) => o.id));
    const kept = connFilters.filter((id) => valid.has(id));
    if (kept.length !== connFilters.length) connFilters = kept;
  }

  $: filtered = statusRows.filter((r) => {
    if (apFilters.length && !apFilters.includes(r.apIp)) return false;
    if (connFilters.length) {
      if (!r.online) return false;
      const matchesConn = connFilters.some((cf) => {
        if (cf === 'wired') return r.band === 'wired';
        if (cf === 'wireless') return isWifiBand(r.band);
        return r.band === cf;
      });
      if (!matchesConn) return false;
    }
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      r.name.toLowerCase().includes(q) ||
      r.ip.toLowerCase().includes(q) ||
      r.mac.toLowerCase().includes(q) ||
      r.apName.toLowerCase().includes(q)
    );
  });

  function downloadText(filename: string, content: string, mime: string) {
    if (typeof document === 'undefined') return;
    const a = document.createElement('a');
    a.href = `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
    a.download = filename;
    document.body.appendChild?.(a);
    a.click();
    a.remove?.();
  }

  async function doUnlockAll() {
    if (!unlockUser.trim() || !unlockPass || unlockingBeacons) return;
    unlockingBeacons = true;
    try {
      const res = await unlockAllBeacons(unauthenticatedIps, unlockUser.trim(), unlockPass);
      unlockPass = '';
      unlockModalOpen = false;
      if (res.failed.length) {
        toast(`Signed in to ${res.succeeded.length} beacons; ${res.failed.length} failed (check password in Beacons).`, 'info');
      } else {
        toast(`Connected to all ${res.succeeded.length} beacons.`, 'success');
      }
      await load(true);
    } finally {
      unlockingBeacons = false;
    }
  }

  function notifyOtherScreens() {
    seenTick = $deviceConfigTick + 1;
    bumpDeviceConfig();
  }

  /** Router holding this device's DHCP reservation; toasts the reason when it cannot be changed now. */
  function writableRouter(r: DeviceRow) {
    const d = deviceRouter(r.mac, controls, r as FleetDeviceRow, gatewayIp, { nodes: beacons, auth: $beaconAuthStates, nameOf: $nodeNameOf });
    if (!d.gate.ok) { toast(d.gate.reason, 'error'); return null; }
    return d.client;
  }
  async function doReserve(r: DeviceRow) {
    const ip = (r.reservedIp ? r.draftIp : r.ip).trim();
    if (!isIpv4(ip)) { toast('Enter a valid IP address (e.g. 192.168.1.50)', 'error'); return; }
    const client = writableRouter(r);
    if (!client) return;
    busy = r.mac;
    try { await reserveIp(r.mac, ip, r.name, r.reserveId, client); toast(`Static IP ${ip} set for ${r.name}`); notifyOtherScreens(); await load(true, true); }
    catch (e) { toast(failText('Could not set the static IP', e), 'error'); }
    finally { busy = ''; }
  }
  async function doUnreserve(r: DeviceRow) {
    if (!r.reserveId) return;
    const client = writableRouter(r);
    if (!client) return;
    busy = r.mac;
    try { await removeReservation(r.reserveId, client); toast(`Static IP removed for ${r.name}`, 'info'); notifyOtherScreens(); await load(true, true); }
    catch (e) { toast(failText('Could not remove the static IP', e), 'error'); }
    finally { busy = ''; }
  }
  async function confirmUnreserve() {
    const r = unreserveTarget;
    if (!r?.reserveId) { unreserveTarget = null; return; }
    unreserveTarget = null;
    await doUnreserve(r);
  }
  async function toggleBlock(r: FleetDeviceRow) {
    const mac = r.mac.toUpperCase();
    const target = deviceTarget(mac, controls, r, gatewayIp);
    const gate = deviceGate(target, { nodes: beacons, auth: $beaconAuthStates, nameOf: $nodeNameOf });
    if (!gate.ok) { toast(gate.reason, 'error'); await load(true, true); return; }
    const current = limitsAt(controls, targetOwner(target, gatewayIp), mac);
    const next = !current.blocked;
    busy = r.mac;
    try {
      await changeLimits(target, gatewayIp, mac, (c) => setBlocked(mac, r.name, next, current.blockId, c), (l) => l.blocked === next);
      toast(next ? `${r.name} blocked from the internet` : `${r.name} unblocked`);
      notifyOtherScreens();
    } catch (e: any) { toast(e?.message ? `Could not change the block setting: ${e.message}` : 'Could not change the block setting', 'error'); }
    finally { busy = ''; await load(true, true); }
  }
  async function doWake(r: DeviceRow) {
    busy = r.mac;
    try { await wake(r.mac); toast(`Wake signal sent to ${r.name}`); }
    catch (e) { toast(failText('Could not wake the device (the "etherwake" package must be installed)', e), 'error'); }
    finally { busy = ''; }
  }
  async function doKick(r: FleetDeviceRow) {
    if (!r.ifname) return;
    busy = r.mac;
    try { await kickClient(r.ifname, r.mac, clientForAp(r.apIp, gatewayIp)); toast(`Disconnected ${r.name} from Wi-Fi`); await load(true, true); }
    catch { toast('Could not disconnect Wi-Fi client', 'error'); }
    finally { busy = ''; }
  }
  function startRename(r: DeviceRow) { editing = r.mac; draftName = r.name === r.mac ? '' : r.name; }
  async function saveRename(r: DeviceRow) {
    busy = r.mac;
    const client = writableRouter(r);
    if (!client) { busy = ''; return; }
    try { await renameDevice(r.mac, draftName, r.reserveId, client); editing = ''; toast('Device renamed'); notifyOtherScreens(); await load(true, true); }
    catch (e) { toast(failText('Could not rename the device', e), 'error'); }
    finally { busy = ''; }
  }

  async function saveManual() {
    if (!isMac(addMac)) { toast('Enter a valid MAC address (AA:BB:CC:DD:EE:FF)', 'error'); return; }
    if (!isIpv4(addIp)) { toast('Enter a valid IPv4 address', 'error'); return; }
    busy = 'manual';
    try {
      await reserveIp(addMac.trim(), addIp.trim(), addName.trim() || addMac.trim(), null);
      toast('Static device added');
      showAdd = false; addMac = ''; addIp = ''; addName = '';
      notifyOtherScreens();
      await load(true, true);
    } catch { toast('Could not add static device', 'error'); }
    finally { busy = ''; }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Everything on your network. Give a device a static IP, block its internet, disconnect it, or wake it up.</p>
  </div>
  {#if !$session.readOnly}
    <button class="btn primary" on:click={() => (showAdd = true)}>+ Add static device</button>
  {/if}
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px">
    <div class="skel" style="height:36px"></div>
    <div class="skel" style="height:36px"></div>
    <div class="skel" style="height:36px"></div>
  </div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={() => { void load(); }}>Retry</button></div></div>
{:else}
  <div class="seg" role="tablist">
    {#each FILTERS as [id, lbl]}
      <button class:active={filter === id} on:click={() => (filter = id)}>{lbl}</button>
    {/each}
  </div>

  <div class="panel">
    <div class="panel-h" style="flex-wrap:wrap;gap:10px">
      <h2>
        Connected &amp; known devices
        <span class="cnt-pill">{filtered.length}{#if filtered.length !== rows.length} / {rows.length}{/if}</span>
      </h2>
      <input class="tsearch" type="search" bind:value={query} placeholder="Search name, IP, MAC, AP…" aria-label="Search devices" />
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <button class="btn sm" type="button" disabled={refreshing} on:click={() => load(true)}>
          <span class="spin-ic" class:spinning={refreshing}><Icon name="i-refresh" size={14} /></span> Refresh
        </button>
        <AutoRefreshBadge
          intervalMs={FLEET_DEFAULT_POLL_MS}
          active={true}
          refreshing={refreshing}
          updatedAt={lastUpdatedAt}
        />
        <button class="btn sm ghost" type="button" style="min-width:auto;height:36px;padding:0 10px" on:click={() => downloadText('flux-devices.csv', exportFleetDevicesCsv(filtered), 'text/csv')}>CSV</button>
        <button class="btn sm ghost" type="button" style="min-width:auto;height:36px;padding:0 10px" on:click={() => downloadText('flux-devices.json', exportFleetDevicesJson(filtered), 'application/json')}>JSON</button>
      </div>
    </div>
    {#if unauthenticatedIps.length > 0 && !$session.readOnly}
      <div class="caution" style="margin:12px 18px 0;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
        <span><b>{unauthenticatedIps.length} beacon{unauthenticatedIps.length === 1 ? '' : 's'} not signed in:</b> Sign in to view exact per-AP clients, VLANs &amp; live rates.</span>
        <button class="btn sm primary" type="button" on:click={() => (unlockModalOpen = true)}>Sign in to all beacons</button>
      </div>
    {/if}
    {#if beacons.length > 0 && filter !== 'offline'}
      <div class="conn-bar" role="group" aria-label="Filter by AP / Node">
        <span class="conn-lbl">AP / Node</span>
        <div class="conn-pills">
          {#each apOptions as opt (opt.id)}
            {@const isSel = opt.id === 'all' ? apFilters.length === 0 : apFilters.includes(opt.id)}
            <button
              type="button"
              class="conn-pill {opt.cls || ''}"
              class:active={isSel}
              aria-pressed={isSel}
              on:click={() => toggleApFilter(opt.id)}
            >
              <span>{opt.label}</span>
              <span class="ccnt">{opt.count}</span>
            </button>
          {/each}
        </div>
      </div>
    {/if}
    {#if filter !== 'offline' && connOptions.length > 1}
      <div class="conn-bar" role="group" aria-label="Filter by connection">
        <span class="conn-lbl">Connection</span>
        <div class="conn-pills">
          {#each connOptions as opt (opt.id)}
            {@const isSel = opt.id === 'all' ? connFilters.length === 0 : connFilters.includes(opt.id)}
            <button
              type="button"
              class="conn-pill"
              class:active={isSel}
              aria-pressed={isSel}
              on:click={() => toggleConnFilter(opt.id)}
            >
              {#if opt.dot}<i class="cdot" style="background:{opt.dot}" aria-hidden="true"></i>{/if}
              <span>{opt.label}</span>
              <span class="ccnt">{opt.count}</span>
            </button>
          {/each}
        </div>
      </div>
    {/if}
    <div style="overflow-x:auto">
      <table class="clients devtable">
        <thead>
          <tr>
            <th>Device</th>
            <th>AP / Node</th>
            <th>Connection</th>
            <th>Static IP<Help text="Always give this device the same local address. Useful for port forwarding, printers, servers and NAS." /></th>
            <th style="text-align:center">Block internet<Help text="Cuts this device off from the internet (it can still reach the router). Toggle back any time." /></th>
            <th style="text-align:right">Actions<Help text="Send Wake-on-LAN or kick a Wi-Fi device off the network." /></th>
          </tr>
        </thead>
        <tbody>
          {#each filtered as r (r.mac)}
            {@const macKey = r.mac.toUpperCase()}
            {@const badges = getDeviceStatusBadges({ blocked: r.blocked, parental: parentalByMac[macKey] ?? null, bandwidth: bwByMac[macKey] ?? null })}
            <tr class:offline={!r.online} class:sel={$inspectedDeviceMac?.toUpperCase() === macKey} on:click={(e) => handleDeviceRowClick(e, r.mac)}>
              <td>
                <div class="cname">
                  <span class="mi"><Icon name={r.kind} size={17} /></span>
                  <span>
                    {#if editing === r.mac}
                      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
                      <span class="renamebox" on:click|stopPropagation>
                        <input class="nameden" type="text" bind:value={draftName} placeholder="Device name" spellcheck="false" />
                        <button class="btn sm" on:click={() => saveRename(r)} disabled={busy === r.mac}>Save</button>
                        <button class="btn icon-only ghost" title="Cancel" on:click={() => (editing = '')} disabled={busy === r.mac}>✕</button>
                      </span>
                    {:else}
                      <b>{r.name}</b>
                      {#if !$session.readOnly}
                        <button class="renamebtn" title="Rename device" aria-label="Rename device" on:click|stopPropagation={() => startRename(r)}>
                          <Icon name="i-edit" size={13} />
                        </button>
                      {/if}
                    {/if}
                    <small class="mono">{r.mac}{#if !r.online} · offline{/if}{#if r.signalDbm != null} · {r.signalDbm} dBm{/if}</small>
                    {#if badges.length}
                      <div class="dev-flags">
                        {#each badges as b}
                          <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
                        {/each}
                      </div>
                    {/if}
                  </span>
                </div>
              </td>
              <td class="dev-td-ap">
                <span class={apRoleCls(r.apIp)}>{r.apName}</span>
                {#if r.vlanId !== '—'}
                  <span class="statechip st-sched" style="margin-left:4px">VLAN {r.vlanId}</span>
                {/if}
                {#if r.portLabel}
                  <div class="hint mono" style="font-size:11.5px;margin-top:3px">{r.portLabel}{r.linkSpeedMbps ? ` · ${formatPortSpeed(r.linkSpeedMbps)}` : ''}</div>
                {:else if r.downMbps != null || r.upMbps != null}
                  <div class="hint mono" style="font-size:11.5px;margin-top:3px">↓ {r.downMbps ?? 0} · ↑ {r.upMbps ?? 0} Mbps</div>
                {/if}
              </td>
              <td class="dev-td-conn">
                {#if r.online}
                  <span class="bandchip {bandClass[r.band]}">{bandName[r.band]}</span>
                  <div class="hint mono" style="margin-top:3px">{r.ip}</div>
                {:else}
                  <span class="hint">{r.ip || '—'}</span>
                {/if}
              </td>
              <td class="dev-td-ip">
                {#if r.reservedIp}
                  <div class="fixip">
                    <input
                      class="ipin"
                      type="text"
                      aria-label={`Static IP address for ${r.name}`}
                      bind:value={r.draftIp}
                      spellcheck="false"
                      disabled={$session.readOnly}
                      on:keydown={(e) => { if (e.key === 'Enter' && r.draftIp.trim() !== r.reservedIp) { e.preventDefault(); void doReserve(r); } }}
                    />
                    {#if !$session.readOnly}
                      <button
                        type="button"
                        class="btn sm primary fixbtn"
                        on:click={() => doReserve(r)}
                        disabled={busy === r.mac || r.draftIp.trim() === r.reservedIp}
                      >Save</button>
                      <button
                        type="button"
                        class="btn sm danger fixbtn"
                        on:click={() => (unreserveTarget = r)}
                        disabled={busy === r.mac}
                      >Delete static IP</button>
                    {/if}
                  </div>
                {:else}
                  <button type="button" class="btn sm fixbtn" on:click={() => doReserve(r)} disabled={$session.readOnly || busy === r.mac || !r.ip}>
                    {r.ip ? `Reserve ${r.ip}` : 'No address yet'}
                  </button>
                {/if}
              </td>
              <td class="dev-td-block" style="text-align:center">
                <span class="mob-lbl">Block internet</span>
                <label class="toggle">
                  <input type="checkbox" checked={r.blocked} on:change={() => toggleBlock(r)} disabled={$session.readOnly || busy === r.mac} />
                  <span class="track"></span><span class="knob"></span>
                </label>
              </td>
              <td class="dev-td-act" style="text-align:right;white-space:nowrap">
                {#if r.ifname && !$session.readOnly}
                  <button class="btn sm danger" on:click={() => doKick(r)} disabled={busy === r.mac} title="Disconnect from Wi-Fi">
                    <Icon name="i-wifi" size={14} /> Kick
                  </button>
                {/if}
                <button class="btn sm wake" on:click={() => doWake(r)} disabled={$session.readOnly || busy === r.mac} title="Wake-on-LAN">
                  <Icon name="i-power" size={14} /> Wake
                </button>
              </td>
            </tr>
          {/each}
          {#if !rows.length}
            <tr><td colspan="6" style="color:var(--muted);padding:22px">No devices seen yet.</td></tr>
          {:else if !filtered.length}
            <tr><td colspan="6" style="color:var(--muted);padding:22px">No devices match this filter.</td></tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>

  <details class="adv" style="max-width:900px"><summary>Advanced details</summary><div class="advb">
    <b>Discovery</b> merges <span class="mono">luci-rpc.getHostHints</span>, <span class="mono">getDHCPLeases</span>, <span class="mono">/proc/net/arp</span>, and <span class="mono">hostapd.*</span>.
    <b>Static IP</b> writes a <span class="mono">config host</span> entry in <span class="mono">/etc/config/dhcp</span>.
    <b>Block internet</b> writes a <span class="mono">config rule</span> in <span class="mono">/etc/config/firewall</span> (<span class="mono">src lan → dest wan</span>, <span class="mono">src_mac</span>, <span class="mono">REJECT</span>).
    <b>Kick</b> calls <span class="mono">hostapd.&lt;ifname&gt; del_client</span>.
    <b>Wake</b> runs <span class="mono">etherwake</span>.
  </div></details>
  <LuciMap maxWidth="900px" rows={[
    { what: 'Rename device or reserve / remove Static IP lease', luci: 'Network → DHCP → Leases', config: '/etc/config/dhcp' },
    { what: 'Block or unblock device internet access', luci: 'Network → Firewall → Traffic Rules', config: '/etc/config/firewall' },
    { what: 'Connected clients & signal stats', luci: 'Status → Overview → Associated Stations / Active DHCPv4 Leases' }
  ]} />
{/if}

<Modal
  open={unlockModalOpen}
  title="Sign in to all beacons"
  confirmLabel={unlockingBeacons ? 'Connecting…' : 'Connect'}
  busy={unlockingBeacons}
  onCancel={() => { if (!unlockingBeacons) unlockModalOpen = false; }}
  onConfirm={doUnlockAll}
>
  <p class="hint" style="margin:0 0 12px">
    Enter the shared router credentials used by your {unauthenticatedIps.length} beacon{unauthenticatedIps.length === 1 ? '' : 's'} to unlock per-AP device counts, VLAN tags, and live throughput.
  </p>
  <div style="display:grid;gap:10px">
    <div>
      <label class="hint" for="un-user" style="display:block;margin-bottom:4px">Username</label>
      <input id="un-user" type="text" bind:value={unlockUser} autocomplete="username" style="width:100%" />
    </div>
    <div>
      <label class="hint" for="un-pass" style="display:block;margin-bottom:4px">Password</label>
      <PasswordInput id="un-pass" bind:value={unlockPass} placeholder="Router password" autocomplete="current-password" />
    </div>
  </div>
</Modal>

<Modal
  open={showAdd}
  title="Add static device"
  confirmLabel="Save Static device"
  busy={busy === 'manual'}
  onCancel={() => (showAdd = false)}
  onConfirm={saveManual}
>
  <div style="display:grid;gap:10px;margin-bottom:12px">
    <div>
      <label class="hint" for="ad-name" style="display:block;margin-bottom:4px">Name</label>
      <input id="ad-name" type="text" bind:value={addName} placeholder="e.g. Home NAS" style="width:100%" />
    </div>
    <div>
      <label class="hint" for="ad-mac" style="display:block;margin-bottom:4px">MAC address</label>
      <input id="ad-mac" type="text" class="mono" bind:value={addMac} placeholder="AA:BB:CC:DD:EE:FF" style="width:100%" />
    </div>
    <div>
      <label class="hint" for="ad-ip" style="display:block;margin-bottom:4px">IPv4 address</label>
      <input id="ad-ip" type="text" class="mono" bind:value={addIp} placeholder={EXAMPLE.hostIp} style="width:100%" />
    </div>
  </div>
</Modal>

<Modal
  open={!!unreserveTarget}
  title={unreserveTarget ? `Delete static IP for ${unreserveTarget.name}?` : 'Delete static IP?'}
  message={unreserveTarget ? `Removes static DHCP reservation ${unreserveTarget.reservedIp} (${unreserveTarget.mac}) from /etc/config/dhcp. This device stays connected and will switch to a dynamic DHCP address on its next renewal.` : ''}
  confirmLabel="Delete static IP"
  danger={true}
  busy={Boolean(unreserveTarget && busy === unreserveTarget.mac)}
  onCancel={() => (unreserveTarget = null)}
  onConfirm={confirmUnreserve}
/>

<style>
  .devtable td { vertical-align: middle; }
  .devtable tr.offline .cname b { color: var(--muted); }
  .fixip { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
  .ipin { min-width: 126px; width: 126px; height: 32px; padding: 5px 9px; font-family: var(--font-body); font-variant-numeric: tabular-nums; font-size: 13px; }
  .btn.sm.fixbtn { min-width: auto; height: 32px; padding: 0 11px; font-size: 13px; }
  .renamebtn { background: none; border: 0; color: var(--muted); cursor: pointer; padding: 2px 5px; opacity: .75; vertical-align: middle; border-radius: 6px; }
  .renamebtn:hover { opacity: 1; color: var(--hover-ink); background: var(--hover-bg); }
  .renamebox { display: inline-flex; gap: 6px; align-items: center; }
  .nameden { min-width: 140px; padding: 5px 8px; font-size: 14px; }
  .conn-bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 11px 20px; border-bottom: 1px solid var(--line-soft); background: color-mix(in srgb, var(--panel-2) 45%, var(--panel)); }
  .conn-lbl { font-size: 11.5px; font-weight: 700; letter-spacing: .8px; text-transform: uppercase; color: var(--muted); }
  .conn-pills { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .conn-pill { display: inline-flex; align-items: center; gap: 7px; height: 30px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--line); background: var(--panel); color: var(--ink-dim); font-size: 13px; font-weight: 600; cursor: pointer; transition: .14s; }
  .conn-pill:hover:not(.active) { background: var(--hover-bg); border-color: var(--accent); color: var(--hover-ink); }
  .conn-pill.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-deep); box-shadow: inset 0 0 0 1px var(--accent); }
  :global(:root[data-theme="dark"]) .conn-pill.active { color: var(--hover-ink); }
  /* Router-kind pills share the badge colours (app.css --node-*, set via the node-* class). */
  .conn-pill[class*='node-'] { border-color: var(--nb); }
  .conn-pill[class*='node-']:hover:not(.active) { border-color: var(--nb); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--nb) 35%, transparent); }
  .conn-pill[class*='node-'].active { background: color-mix(in srgb, var(--nb) 14%, var(--panel)); border-color: var(--nb); color: color-mix(in srgb, var(--nb) 78%, var(--ink)); box-shadow: inset 0 0 0 1px var(--nb); }
  .conn-pill:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .cdot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; }
  .ccnt { font-size: 11.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .conn-pill.active .ccnt { color: inherit; opacity: .85; }
  .mob-lbl { display: none; }
  @media (max-width: 760px) {
    .devtable thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
    .devtable tbody { display: grid; gap: 10px; padding: 12px; }
    .devtable tbody tr {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 10px 12px;
      padding: 13px 14px;
      border: 1px solid var(--line);
      border-radius: 13px;
      background: var(--panel);
      box-shadow: var(--shadow-sm);
    }
    .devtable tbody td { padding: 0; border-bottom: 0; }
    .devtable tbody td:first-child { grid-column: 1 / -1; }
    .devtable tbody td.dev-td-conn { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .devtable tbody td.dev-td-block {
      display: flex; align-items: center; gap: 8px; justify-content: flex-end; text-align: left !important;
    }
    .mob-lbl { display: inline; font-size: 12.5px; color: var(--muted); font-weight: 600; }
    .devtable tbody td.dev-td-ip { grid-column: 1 / -1; }
    .devtable tbody td.dev-td-ip .fixip { width: 100%; }
    .devtable tbody td.dev-td-ip .ipin { flex: 1 1 130px; width: auto; min-width: 0; }
    .devtable tbody td.dev-td-act {
      grid-column: 1 / -1;
      display: flex; gap: 8px; justify-content: flex-end; text-align: left !important;
      padding-top: 8px; border-top: 1px solid var(--line-soft);
    }
    .devtable tbody td.dev-td-act .btn { flex: 1; min-width: 0; }
  }
</style>
