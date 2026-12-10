<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import ApDetailPage from '../components/ApDetailPage.svelte';
  import { applyWiredAp, finalizeApServices, loadApState, type ApState } from '../lib/apMode';
  import { startRollbackConfirm } from '../lib/confirm';
  import { checkBeaconIpConflict, isValidPairingPin, pickNextFreeMeshIp } from '../lib/meshCrypto';
  import {
    meshSyncState,
    reconcileOutOfSyncNodes,
    removeBeaconFromNetwork,
    syncSingleAdoptedBeacon,
    type ManagedBeacon
  } from '../lib/meshSync';
  import { enableGatewayNtpServer, ensureRouterClockSynced, type ClockSyncResult } from '../lib/timeSync';
  import {
    go,
    pendingHealthAuthReturnIp,
    pendingHealthOrigin,
    pendingHealthTargetIp,
    pendingManageBeaconIp,
    session
  } from '../lib/stores';
  import { toast } from '../lib/toast';
  import { call } from '../lib/ubus';
  import { isIpv4 } from '../lib/validate';
  import { fleetUpdateState, pendingUpdateSummary, refreshFleetUpdateChecks } from '../lib/update';

  $: updateByIp = new Map($fleetUpdateState.routers.map((r) => [r.ip, r]));

  interface MeshStatus {
    role?: string;
    backhaul?: string;
    roaming?: boolean;
    mode?: string;
    pin?: string;
    join_code?: string;
    join_code_iat?: number;
    profile_rev?: string;
    ntp_server_ready?: boolean;
  }

  interface MeshInfo {
    monitor_join?: boolean;
    pin_crypto?: boolean;
    snapshot_available?: boolean;
    engine?: string;
    usteer?: boolean;
    dawn?: boolean;
  }

  interface MeshNode {
    name?: string;
    ip?: string;
    role?: string;
    mode?: string;
    backhaul?: string;
    signal?: string | number;
    profile_rev?: string;
    clientCount?: number;
    self?: boolean;
  }

  interface JoinPreview {
    ok: boolean;
    message?: string;
    mesh_id?: string;
    main_ip: string;
    mask: string;
    used_ips: string[];
    country?: string;
    zonename?: string;
    timezone?: string;
    ntp_server_ready?: boolean;
    profile_rev?: string;
    ssid_names?: string[];
    ssids_count?: number;
    iat?: number;
    expires_in_sec?: number;
    current_ip: string;
    current_mask: string;
    current_gw?: string;
    already_ap_mode?: boolean;
    ip_conflict: 'ok' | 'gateway' | 'peer' | 'outside_subnet';
    suggested_ip: string;
  }

  let loading = true;
  let refreshingNodes = false;
  let joining = false;
  let promoting = false;
  let rotatingPin = false;
  let enablingNtp = false;
  let meshInstalled = false;
  let meshStatus: MeshStatus | null = null;
  let meshInfo: MeshInfo = {};
  let meshNodes: MeshNode[] = [];
  let apState: ApState | null = null;
  let joinCodeEl: HTMLInputElement | null = null;
  let showGatewayPin = false;
  let showJoinPin = false;
  let showAddRouter = false;
  let clockBanner: ClockSyncResult | null = null;

  let codeCountdown = 30;
  let rotateTimer: ReturnType<typeof setInterval> | undefined;

  let managedBeacon: ManagedBeacon | null = null;
  let syncingIp = '';
  let removeTarget: MeshNode | null = null;
  let removeRestoreSnapshot = true;
  let removingBeacon = false;

  let joinCodeInput = '';
  let joinPinInput = '';
  let joinPreview: JoinPreview | null = null;
  let previewingJoin = false;
  let joinModalOpen = false;
  let joinStep: 'choose' | 'adopt' | 'monitor_conflict' = 'choose';

  // Adopt review & edit state (§0.E2)
  let apProto: 'static' | 'dhcp' = 'static';
  let apIp = '192.168.1.2';
  let apGw = '192.168.1.1';
  let editApIp = false;
  let editApGw = false;
  let allowForeignGw = false;

  // Monitor IP conflict + default-ON clock/country sync state (§0.B2 & §0.E)
  let monitorIp = '192.168.1.2';
  let monitorSyncTimeAndCountry = true;

  $: addedRouters = meshNodes.filter((n) => !n.self);
  $: gatewayRev = meshStatus?.role === 'controller' ? (meshStatus?.profile_rev || '') : (addedRouters.find((n) => n.role === 'controller')?.profile_rev || '');

  $: adoptIpConflict = joinPreview && apProto === 'static'
    ? checkBeaconIpConflict(apIp, joinPreview.main_ip, joinPreview.mask, joinPreview.used_ips)
    : 'ok';
  $: adoptGwDiffers = Boolean(joinPreview && apProto === 'static' && apGw.trim() && apGw.trim() !== joinPreview.main_ip);
  $: adoptInvalid = apProto === 'static' && (!isIpv4(apIp.trim()) || !isIpv4(apGw.trim()) || adoptIpConflict !== 'ok' || (adoptGwDiffers && !allowForeignGw));

  $: monitorIpConflict = joinPreview
    ? checkBeaconIpConflict(monitorIp, joinPreview.main_ip, joinPreview.mask, joinPreview.used_ips)
    : 'ok';

  function suggestSatIp(ip?: string): string {
    const p = String(ip || '').split('.');
    if (p.length === 4) {
      if (p[3] !== '1') return p.join('.');
      p[3] = '2';
      return p.join('.');
    }
    return '192.168.1.2';
  }

  function suggestGw(ip: string): string {
    const p = String(ip || '').split('.');
    if (p.length === 4) {
      p[3] = '1';
      return p.join('.');
    }
    return '192.168.1.1';
  }

  function routerModeLabel(n: MeshNode): string {
    if (n.mode === 'monitor') return 'Monitored AP';
    if (n.role === 'controller') return 'Gateway';
    return 'Adopted AP';
  }

  function conflictText(kind: string): string {
    if (kind === 'outside_subnet') return 'Different network — the Gateway cannot reach this IP directly.';
    if (kind === 'gateway') return 'Matches the Gateway IP — will cause an immediate network conflict.';
    if (kind === 'peer') return 'Already used by another beacon on this network.';
    return '';
  }

  function isOutOfSync(n: MeshNode): boolean {
    if (n.mode === 'monitor' || n.role === 'controller') return false;
    const revMismatch = Boolean(gatewayRev && n.profile_rev && n.profile_rev !== gatewayRev);
    const storeFlag = Boolean(n.ip && $meshSyncState.outOfSyncIps.includes(n.ip));
    return revMismatch || storeFlag;
  }

  function openManage(n: MeshNode) {
    if (!n.ip) { toast('Beacon has no IP address yet', 'error'); return; }
    managedBeacon = {
      ip: n.ip,
      name: n.name,
      role: n.role,
      mode: n.mode,
      backhaul: n.backhaul,
      signal: n.signal,
      profile_rev: n.profile_rev
    };
  }

  function openRemoveModal(n: MeshNode) {
    removeTarget = n;
    removeRestoreSnapshot = n.mode !== 'monitor';
  }

  async function confirmRemoveBeacon() {
    if (!removeTarget?.ip || removingBeacon) return;
    removingBeacon = true;
    try {
      const res = await removeBeaconFromNetwork({
        ip: removeTarget.ip,
        name: removeTarget.name,
        mode: removeTarget.mode,
        restoreSnapshot: removeRestoreSnapshot,
        gatewayIp: apState?.lanIp || '',
        gatewayMask: apState?.lanNetmask || '255.255.255.0',
        usedIps: meshNodes.map((x) => x.ip || '').filter(Boolean)
      });
      toast(res.message, 'success');
      if (managedBeacon?.ip === removeTarget.ip) managedBeacon = null;
      removeTarget = null;
      await load(true);
    } catch (e: any) {
      toast(e?.message || 'Could not remove beacon', 'error');
    } finally {
      removingBeacon = false;
    }
  }

  async function syncRowNow(n: MeshNode) {
    if (!n.ip || syncingIp) return;
    syncingIp = n.ip;
    try {
      const res = await syncSingleAdoptedBeacon(n.ip);
      if (!res.ok) {
        toast(res.error || 'Open Manage to sign in to this beacon first, then click Sync WiFi.', 'info');
        openManage(n);
        return;
      }
      toast(`Synced Wi-Fi to ${n.name || n.ip}`, 'success');
      await load(true);
    } finally {
      syncingIp = '';
    }
  }

  function startRotationTicker() {
    if (rotateTimer) clearInterval(rotateTimer);
    codeCountdown = 30;
    if (meshStatus?.role !== 'controller') return;
    rotateTimer = setInterval(async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      codeCountdown--;
      if (codeCountdown <= 0) {
        codeCountdown = 30;
        const fresh = await call<MeshStatus>('flux.mesh', 'status', {}, { retries: 0 }).catch(() => null);
        if (fresh?.join_code) meshStatus = { ...meshStatus, ...fresh };
      }
    }, 1000);
  }

  async function load(forceRefresh = false) {
    if (forceRefresh) {
      refreshingNodes = true;
    } else {
      loading = true;
    }
    try {
      const clk = await ensureRouterClockSynced({ readOnly: Boolean($session.readOnly) });
      clockBanner = clk.status === 'ok' || clk.status === 'corrected' ? null : clk;
      if (clk.status === 'corrected') toast(clk.message, 'info');

      const res = await call<MeshStatus>('flux.mesh', 'status', {}, { retries: 0 });
      meshInstalled = true;
      meshStatus = res ?? {};
      const [infoRes, nodesRes, apRes] = await Promise.all([
        call<MeshInfo>('flux.mesh', 'info', {}, { retries: 0 }).catch(() => ({})),
        call<{ nodes?: MeshNode[] }>('flux.mesh', 'nodes', forceRefresh ? { refresh: true } : {}, { retries: 0 }).catch(() => ({ nodes: [] })),
        loadApState().catch(() => null)
      ]);
      meshInfo = infoRes ?? {};
      meshNodes = Array.isArray(nodesRes?.nodes) ? nodesRes.nodes : [];
      apState = apRes;
      reconcileOutOfSyncNodes(meshNodes, String(meshStatus?.profile_rev || ''));
      const deepIp = $pendingManageBeaconIp;
      if (deepIp) {
        const hit = meshNodes.find((n) => n.ip === deepIp && !n.self && n.role !== 'controller');
        pendingManageBeaconIp.set(null);
        if (hit) openManage(hit);
      }
      if (apState && !forceRefresh) {
        apProto = apState.lanProto === 'dhcp' ? 'dhcp' : 'static';
        apIp = suggestSatIp(apState.lanIp);
        apGw = apState.lanGateway || suggestGw(apIp);
      }
      startRotationTicker();
      if (!$session.readOnly) {
        void refreshFleetUpdateChecks({ forceRefresh: forceRefresh }).catch(() => {});
      }
    } catch {
      meshInstalled = false;
      meshStatus = null;
      meshInfo = {};
      meshNodes = [];
      apState = null;
    } finally {
      loading = false;
      refreshingNodes = false;
    }
  }

  onMount(() => { void load(false); });
  onDestroy(() => { clearInterval(rotateTimer); });

  async function copyText(val: string, label: string) {
    const clean = val.trim();
    if (!clean) {
      toast(`No ${label.toLowerCase()} available`, 'info');
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(clean);
        toast(`${label} copied`, 'success');
        return;
      }
    } catch {
      // Fallback below
    }
    if (label === 'Join code' && joinCodeEl) {
      joinCodeEl.focus();
      joinCodeEl.select();
    }
    try {
      if (typeof document !== 'undefined' && document.execCommand?.('copy')) {
        toast(`${label} copied`, 'success');
        return;
      }
    } catch {
      // Ignore fallback error
    }
    toast(`Select and copy the ${label.toLowerCase()}`, 'info');
  }

  async function rotatePinAndCode() {
    if ($session.readOnly || rotatingPin) return;
    rotatingPin = true;
    try {
      const r = await call<{ ok?: boolean; pin?: string; join_code?: string; join_code_iat?: number }>('flux.mesh', 'rotate_pin', {}, { retries: 0 });
      if (r?.ok) {
        meshStatus = { ...meshStatus, pin: r.pin, join_code: r.join_code, join_code_iat: r.join_code_iat };
        codeCountdown = 30;
        toast('New 8-digit pairing PIN and Join code generated', 'success');
      }
    } catch (err: any) {
      toast(err?.message || 'Could not rotate pairing PIN', 'error');
    } finally {
      rotatingPin = false;
    }
  }

  async function turnOnGatewayNtp() {
    if ($session.readOnly || enablingNtp) return;
    enablingNtp = true;
    try {
      await enableGatewayNtpServer(Boolean($session.readOnly));
      if (meshStatus) meshStatus = { ...meshStatus, ntp_server_ready: true };
      toast('Gateway NTP time server enabled for beacons', 'success');
    } catch (err: any) {
      toast(err?.message || 'Could not enable Gateway NTP server', 'error');
    } finally {
      enablingNtp = false;
    }
  }

  async function makeMainRouter() {
    if ($session.readOnly || promoting || joining) return;
    promoting = true;
    try {
      await call('flux.mesh', 'set_role', { role: 'controller', backhaul: 'wired' }, { retries: 0 });
      toast('This router is now the mesh Gateway', 'success');
      await load();
    } catch (err: any) {
      toast(err?.message || 'Could not change mesh role', 'error');
    } finally {
      promoting = false;
    }
  }

  async function openJoinModal() {
    if ($session.readOnly || joining || promoting || previewingJoin) return;
    const codeVal = joinCodeInput.trim();
    const pinVal = joinPinInput.trim();
    if (!codeVal) { toast('Paste the join code first', 'error'); return; }
    if (meshInfo?.pin_crypto !== false && !isValidPairingPin(pinVal)) {
      toast('Enter the 8-digit pairing PIN from the Gateway', 'error');
      return;
    }

    previewingJoin = true;
    try {
      // §0.B2 Mandatory first step: verify & correct router clock before decoding Join Code TTL or making edits
      const clk = await ensureRouterClockSynced({ readOnly: Boolean($session.readOnly) });
      clockBanner = clk.status === 'ok' || clk.status === 'corrected' ? null : clk;
      if (clk.status === 'corrected') toast(clk.message, 'info');
      if (clk.status === 'readonly_blocked' || clk.status === 'clock_suspect' || clk.status === 'mismatch') {
        toast(clk.message, 'error');
        return;
      }

      const p = await call<JoinPreview>('flux.mesh', 'preview_join', { code: codeVal, pin: pinVal }, { retries: 0 }).catch(() => null);
      if (p && p.ok) {
        joinPreview = p;
        const alreadyAp = Boolean(p.already_ap_mode || apState?.currentMode === 'wired_ap');
        apProto = apState?.lanProto === 'dhcp' ? 'dhcp' : 'static';
        apIp = alreadyAp ? (p.current_ip || apState?.lanIp || p.suggested_ip) : (p.suggested_ip || suggestSatIp(p.current_ip));
        apGw = alreadyAp ? (p.current_gw || apState?.lanGateway || p.main_ip) : (p.main_ip || suggestGw(apIp));
        monitorIp = p.ip_conflict === 'ok' ? (p.current_ip || apState?.lanIp || p.suggested_ip) : p.suggested_ip;
        editApIp = !alreadyAp;
        editApGw = !alreadyAp;
        allowForeignGw = false;
      } else if (p && !p.ok) {
        toast(p.message || "That join code or PIN isn't valid", 'error');
        return;
      } else {
        // Legacy fallback when router runs older flux.mesh without preview_join
        joinPreview = null;
        if (apState) {
          apProto = apState.lanProto === 'dhcp' ? 'dhcp' : 'static';
          apIp = suggestSatIp(apState.lanIp);
          apGw = apState.lanGateway || suggestGw(apIp);
        }
        editApIp = true;
        editApGw = true;
      }

      monitorSyncTimeAndCountry = true;
      joinStep = 'choose';
      joinModalOpen = true;
    } finally {
      previewingJoin = false;
    }
  }

  function cancelJoinModal() {
    if (joining) return;
    if (joinStep === 'adopt' || joinStep === 'monitor_conflict') {
      joinStep = 'choose';
      return;
    }
    joinModalOpen = false;
  }

  async function runMonitorJoin(bypassConflictCheck = false) {
    if ($session.readOnly || joining) return;
    const codeVal = joinCodeInput.trim();
    const pinVal = joinPinInput.trim();
    if (!codeVal) { toast('Paste the join code first', 'error'); return; }
    if (!meshInfo?.monitor_join) {
      toast('Update flux-mesh on this router before using Monitor mode so Wi-Fi settings stay unchanged.', 'error');
      return;
    }

    if (!bypassConflictCheck && joinPreview && joinPreview.ip_conflict !== 'ok') {
      monitorIp = joinPreview.suggested_ip;
      joinStep = 'monitor_conflict';
      return;
    }

    const nextIp = monitorIp.trim();
    const currentIp = joinPreview?.current_ip || apState?.lanIp || '';
    const changingIp = Boolean(bypassConflictCheck && nextIp && nextIp !== currentIp);
    if (changingIp && !isIpv4(nextIp)) {
      toast('Enter a valid IPv4 address for this Monitored AP', 'error');
      return;
    }
    if (changingIp && joinPreview && checkBeaconIpConflict(nextIp, joinPreview.main_ip, joinPreview.mask, joinPreview.used_ips) !== 'ok') {
      toast('Choose an unused IP inside the Gateway subnet or separate non-conflicting subnet', 'error');
      return;
    }

    joining = true;
    try {
      const r = await call<{ ok?: boolean; message?: string }>(
        'flux.mesh',
        'join',
        {
          code: codeVal,
          pin: pinVal,
          monitor: true,
          ntp_sync: monitorSyncTimeAndCountry,
          country_sync: monitorSyncTimeAndCountry
        },
        { retries: 0 }
      );
      if (!r || !r.ok) {
        toast(r?.message || "That join code isn't valid", 'error');
        return;
      }

      if (changingIp && joinPreview) {
        await call('uci', 'set', { config: 'network', section: 'lan', values: { ipaddr: nextIp, netmask: joinPreview.mask || '255.255.255.0' } });
        await call('uci', 'apply', { rollback: true, timeout: 90 });
        joinModalOpen = false;
        joinCodeInput = '';
        joinPinInput = '';
        startRollbackConfirm('Monitored AP LAN IP change', { timeout: 90, newIp: nextIp, onKeep: load, onRevert: load });
        return;
      }

      joinModalOpen = false;
      joinCodeInput = '';
      joinPinInput = '';
      toast(r.message || 'Added as Monitored AP', 'success');
      await load();
    } catch (err: any) {
      toast(err?.message || 'Could not add router as Monitored AP', 'error');
    } finally {
      joining = false;
    }
  }

  async function runAdoptJoin() {
    if ($session.readOnly || joining) return;
    const codeVal = joinCodeInput.trim();
    const pinVal = joinPinInput.trim();
    if (!codeVal) { toast('Paste the join code first', 'error'); return; }
    if (adoptInvalid) {
      toast(conflictText(adoptIpConflict) || 'Resolve LAN IP / Gateway validation errors first', 'error');
      return;
    }

    const alreadyAp = Boolean(joinPreview?.already_ap_mode || apState?.currentMode === 'wired_ap');
    const cleanIp = apIp.trim();
    const cleanGw = apGw.trim();
    const netChanged = !alreadyAp || (apState && (cleanIp !== apState.lanIp || cleanGw !== apState.lanGateway || apProto !== apState.lanProto));

    if (apProto === 'static') {
      if (!isIpv4(cleanIp)) { toast('Enter a valid AP IP address', 'error'); return; }
      if (cleanGw && !isIpv4(cleanGw)) { toast('Enter a valid Gateway IP address', 'error'); return; }
    }

    joining = true;
    try {
      const r = await call<{ ok?: boolean; ssid?: string; message?: string }>(
        'flux.mesh',
        'join',
        { code: codeVal, pin: pinVal, monitor: false, ntp_sync: true, country_sync: true },
        { retries: 0 }
      );
      if (!r || !r.ok) {
        toast(r?.message || "That join code isn't valid", 'error');
        return;
      }
      joinModalOpen = false;
      joinCodeInput = '';
      joinPinInput = '';
      toast(r.message || 'Adopted into mesh', 'success');

      if (apState && netChanged) {
        await applyWiredAp({
          state: apState,
          lanProto: apProto,
          lanIp: cleanIp,
          lanNetmask: joinPreview?.mask || apState.lanNetmask || '255.255.255.0',
          lanGateway: cleanGw,
          lanDns: cleanGw || joinPreview?.main_ip || apState.lanDns || '192.168.1.1',
          includeWanPort: Boolean(apState.canBridgeWanPort),
          disableServices: true,
          syncWifi: false,
          wifiSsid: r.ssid || '',
          wifiEncryption: 'sae-mixed',
          wifiKey: '',
          fastRoaming: true
        });
        const newIp = apProto === 'static' && cleanIp !== apState.lanIp ? cleanIp : undefined;
        startRollbackConfirm('Wired Access Point & Mesh Join', {
          timeout: 90,
          newIp,
          onKeep: async () => {
            await finalizeApServices(true);
            await load();
          },
          onRevert: load
        });
        return;
      }

      await load();
    } catch (err: any) {
      toast(err?.message || 'Could not adopt router into mesh', 'error');
    } finally {
      joining = false;
    }
  }
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">Network</div>
    <h1>Beacons</h1>
    <p>Centralized management, adoption, and health monitoring for all access points across your network.</p>
  </div>
</div>

{#if managedBeacon}
  <div class="beacons-master">
    <aside class="panel beacon-side" aria-label="Beacons list">
      <div class="panel-h">
        <h2>Beacons <span class="cnt-pill">{addedRouters.length}</span></h2>
      </div>
      <div class="panel-b devlist" style="padding:10px;gap:6px">
        {#each addedRouters as node}
          {@const active = node.ip && managedBeacon.ip === node.ip}
          <button
            type="button"
            class="devrow2"
            class:sel={active}
            on:click={() => openManage(node)}
          >
            <span class="ic"><Icon name="d-router" size={16} /></span>
            <span class="dn">
              <b>{node.name || node.ip || 'Router'}</b>
              <small class="mono">{node.ip || '—'}</small>
              <span class="dev-flags">
                <span class="statechip {node.role === 'controller' ? 'st-gw' : node.mode === 'monitor' ? 'st-sched' : 'st-ok'}">{routerModeLabel(node)}</span>
                {#if isOutOfSync(node)}
                  <span class="statechip st-paused">Out of sync</span>
                {/if}
              </span>
            </span>
          </button>
        {/each}
      </div>
    </aside>
    <div class="beacon-main">
      <ApDetailPage
        beacon={managedBeacon}
        gatewayIp={apState?.lanIp || ''}
        gatewayProfileRev={gatewayRev}
        onClose={() => { managedBeacon = null; }}
        onRefreshBeacons={() => { void load(true); }}
        onOpenHealth={(ip) => {
          pendingHealthOrigin.set({ route: 'beacons', beaconIp: ip });
          pendingHealthTargetIp.set(ip);
          go('hub-diag', 'health');
        }}
        onAuthSuccess={(ip) => {
          if ($pendingHealthAuthReturnIp === ip) {
            pendingHealthAuthReturnIp.set(null);
            pendingHealthTargetIp.set(ip);
            go('hub-diag', 'health');
          }
        }}
      />
    </div>
  </div>
{:else}
{#if clockBanner && (clockBanner.status === 'clock_suspect' || clockBanner.status === 'readonly_blocked' || clockBanner.status === 'mismatch')}
  <div class="caution" style="margin-bottom:16px">
    <Icon name="i-warn" size={18} />
    <span>{clockBanner.message}</span>
  </div>
{/if}

{#if loading}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h"><h2>Add another router</h2><span class="sub">extend coverage</span></div>
    <div class="panel-b"><div class="skel" style="height:108px"></div></div>
  </div>
{:else if !meshInstalled}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h"><h2>Add another router</h2><span class="sub">extend coverage</span></div>
    <div class="panel-b">
      <p style="margin:0 0 6px"><b>Mesh isn't set up on this router yet.</b></p>
      <p class="hint" style="margin:0 0 14px">
        Install the Flux Mesh backend (<span class="mono">apk add flux-full flux-mesh</span>) to add satellite routers or join an existing mesh.
      </p>
      <button class="btn primary" type="button" on:click={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
    </div>
  </div>
{:else if meshStatus?.role === 'controller'}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>Add another router</h2>
      <span class="sub">extend coverage{#if showAddRouter} · rotates in {codeCountdown}s{/if}</span>
      <button
        class="btn sm {showAddRouter ? '' : 'primary'}"
        type="button"
        aria-expanded={showAddRouter}
        on:click={() => (showAddRouter = !showAddRouter)}
      >{showAddRouter ? 'Hide' : 'Add'}</button>
    </div>
    {#if showAddRouter}
      <div class="panel-b">
      <ol style="margin:0 0 10px;padding-left:20px;line-height:1.9">
        <li>Install Flux + <span class="mono">flux-mesh</span> on the second router.</li>
        <li>Open <b>Beacons → Join an existing mesh</b> on the second router and enter both the <b>Join code</b> and <b>8-digit Pairing PIN</b> (codes expire after 10 minutes).</li>
        <li>Connect an Ethernet cable from any LAN port on this Gateway to the second router.</li>
      </ol>

      <div class="form-row">
        <label class="lbl" for="beacon-pair-pin">8-digit Pairing PIN<small>required to decrypt join codes</small></label>
        <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
          <div style="position:relative;flex:1 1 0;min-width:0;display:flex;align-items:center">
            <input
              id="beacon-pair-pin"
              type={showGatewayPin ? 'text' : 'password'}
              class="mono"
              readonly
              value={meshStatus?.pin || '••••••••'}
              style="width:100%;padding-right:38px"
            />
            <button
              type="button"
              class="field-btn"
              aria-label={showGatewayPin ? 'Hide Pairing PIN' : 'Show Pairing PIN'}
              title={showGatewayPin ? 'Hide' : 'Show'}
              on:click={() => (showGatewayPin = !showGatewayPin)}
            >
              <Icon name={showGatewayPin ? 'i-eye-off' : 'i-eye'} size={16} />
            </button>
          </div>
          <button
            class="btn icon-only"
            type="button"
            title="Generate fresh Pairing PIN &amp; Join code"
            aria-label="Generate fresh Pairing PIN and Join code"
            disabled={rotatingPin || $session.readOnly}
            on:click={rotatePinAndCode}
          >
            <Icon name="i-refresh" size={15} />
          </button>
          <button
            class="btn"
            type="button"
            style="min-width:86px;justify-content:center;flex:0 0 auto"
            on:click={() => copyText(meshStatus?.pin || '', 'Pairing PIN')}
          >Copy</button>
        </div>
      </div>

      <div class="form-row" style="border:0;padding-bottom:0">
        <label class="lbl" for="beacon-join-code">Join code<small>encrypted · rotates every 30s</small></label>
        <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
          <input
            id="beacon-join-code"
            bind:this={joinCodeEl}
            type="text"
            class="mono"
            readonly
            value={meshStatus?.join_code || ''}
            style="flex:1 1 0;min-width:0"
          />
          <button
            class="btn icon-only"
            type="button"
            title="Generate fresh Pairing PIN &amp; Join code"
            aria-label="Generate fresh Join code and Pairing PIN"
            disabled={rotatingPin || $session.readOnly}
            on:click={rotatePinAndCode}
          >
            <Icon name="i-refresh" size={15} />
          </button>
          <button
            class="btn"
            type="button"
            style="min-width:86px;justify-content:center;flex:0 0 auto"
            on:click={() => copyText(meshStatus?.join_code || '', 'Join code')}
          >Copy</button>
        </div>
      </div>

      {#if meshStatus?.ntp_server_ready === false && !$session.readOnly}
        <div class="caution" style="margin-top:12px;justify-content:space-between;flex-wrap:wrap;gap:10px">
          <span><b>Clock server off:</b> Enable Gateway NTP server so beacons stay time-synced automatically without an open browser tab.</span>
          <button class="btn sm primary" type="button" disabled={enablingNtp} on:click={turnOnGatewayNtp}>
            {enablingNtp ? 'Enabling…' : 'Enable Gateway NTP'}
          </button>
        </div>
      {/if}
    </div>
    {/if}
  </div>
{:else if meshStatus?.role === 'agent'}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>Joined to mesh</h2>
      <span class="sub">{meshStatus?.mode === 'monitor' ? 'Monitored AP' : 'Adopted AP'}</span>
    </div>
    <div class="panel-b">
      <p style="margin:0 0 6px"><b>This router is already part of a mesh network.</b></p>
      <p class="hint" style="margin:0 0 14px">
        Manage roaming settings, inspect mesh routers, or leave this mesh from Mesh Wi-Fi.
      </p>
      <button class="btn primary" type="button" on:click={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
    </div>
  </div>
{:else}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>Add another router</h2>
      <span class="sub">extend coverage</span>
      <button
        class="btn sm {showAddRouter ? '' : 'primary'}"
        type="button"
        aria-expanded={showAddRouter}
        on:click={() => (showAddRouter = !showAddRouter)}
      >{showAddRouter ? 'Hide' : 'Add'}</button>
    </div>
    {#if showAddRouter}
      <div class="panel-b">
        <p style="margin:0 0 6px"><b>This router is currently standalone.</b></p>
        <p class="hint" style="margin:0 0 14px">
          Make this router the mesh Gateway to generate a PIN-protected Join code for adding satellite routers.
        </p>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button
            class="btn primary"
            type="button"
            disabled={promoting || joining || $session.readOnly}
            on:click={makeMainRouter}
          >{promoting ? 'Setting up…' : 'Make this the Gateway'}</button>
          <button class="btn" type="button" on:click={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
        </div>
      </div>
    {/if}
  </div>

  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>Join an existing mesh</h2>
      <span class="sub">for a satellite router</span>
    </div>
    <div class="panel-b">
      <div class="form-row" style="padding-bottom:8px">
        <label class="lbl" for="beacon-join-input">Join code<small>from the Gateway’s Beacons page</small></label>
        <div class="ctl" style="flex-wrap:nowrap">
          <input
            id="beacon-join-input"
            type="text"
            class="mono"
            bind:value={joinCodeInput}
            placeholder="paste FM3 join code"
            disabled={joining || promoting || previewingJoin || $session.readOnly}
            style="flex:1 1 0;min-width:0"
          />
        </div>
      </div>

      <div class="form-row" style="border:0;padding-bottom:8px">
        <label class="lbl" for="beacon-join-pin">8-digit Pairing PIN<small>shown on the Gateway</small></label>
        <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
          <div style="position:relative;flex:1 1 0;min-width:0;max-width:260px;display:flex;align-items:center">
            <input
              id="beacon-join-pin"
              type={showJoinPin ? 'text' : 'password'}
              inputmode="numeric"
              maxlength="8"
              class="mono"
              bind:value={joinPinInput}
              placeholder="8-digit PIN"
              disabled={joining || promoting || previewingJoin || $session.readOnly}
              style="width:100%;padding-right:38px"
            />
            <button
              type="button"
              class="field-btn"
              aria-label={showJoinPin ? 'Hide Pairing PIN' : 'Show Pairing PIN'}
              title={showJoinPin ? 'Hide' : 'Show'}
              on:click={() => (showJoinPin = !showJoinPin)}
            >
              <Icon name={showJoinPin ? 'i-eye-off' : 'i-eye'} size={16} />
            </button>
          </div>
          <button
            class="btn primary"
            type="button"
            style="min-width:96px;flex:0 0 auto"
            disabled={joining || promoting || previewingJoin || $session.readOnly || !joinCodeInput.trim()}
            on:click={() => void openJoinModal()}
          >{previewingJoin ? 'Checking…' : joining ? 'Working…' : 'Join'}</button>
        </div>
      </div>

      <div class="hint" style="margin-top:4px">
        Clicking <b>Join</b> verifies clock sync, decrypts the code using your 8-digit PIN, and lets you choose <b>Adopt</b> or <b>Monitor</b>.
      </div>
    </div>
  </div>
{/if}

{#if !loading && meshInstalled}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>Beacons in network <span class="cnt-pill">{addedRouters.length}</span></h2>
      <div style="margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        {#if $pendingUpdateSummary.beaconCount > 0 && !$session.readOnly}
          <button
            class="btn sm primary"
            type="button"
            on:click={() => go('hub-system', 'software')}
          >Update Beacons ({$pendingUpdateSummary.beaconCount})</button>
        {/if}
        <button
          class="btn sm"
          type="button"
          disabled={refreshingNodes}
          on:click={() => load(true)}
        ><Icon name="i-refresh" size={14} /> {refreshingNodes ? 'Refreshing…' : 'Refresh'}</button>
      </div>
    </div>
    {#if !addedRouters.length}
      <div class="panel-b">
        <p class="hint" style="margin:0">No beacons in network discovered yet.</p>
      </div>
    {:else}
      <div class="tbl-desktop" style="overflow-x:auto">
        <table class="clients">
          <thead>
            <tr><th>Router</th><th>Mode</th><th>Link</th><th style="text-align:right">Actions</th></tr>
          </thead>
          <tbody>
            {#each addedRouters as node}
              <tr>
                <td>
                  <div class="cname">
                    <span class="mi"><Icon name="d-router" size={17} /></span>
                    <span><b>{node.name || node.ip || 'Router'}</b><small class="mono">{node.ip || '—'}</small></span>
                  </div>
                </td>
                <td>
                  <span class="statechip {node.role === 'controller' ? 'st-gw' : node.mode === 'monitor' ? 'st-sched' : 'st-ok'}">{routerModeLabel(node)}</span>
                  {#if isOutOfSync(node)}
                    <span class="statechip st-paused" style="margin-left:6px">Out of sync</span>
                  {/if}
                  {#if node.ip && updateByIp.get(node.ip)?.hasUpdate}
                    <span class="statechip st-sched" style="margin-left:6px">Update {updateByIp.get(node.ip)?.availableVersion.replace(/-r?\d+$/, '')}</span>
                  {/if}
                </td>
                <td>
                  {#if node.signal != null && node.signal !== ''}
                    <span class="chip" style="margin:0">Wireless ({node.signal} dBm)</span>
                  {:else}
                    <span class="chip" style="margin:0">{node.backhaul === 'wireless' ? 'Wireless' : 'Wired'}</span>
                  {/if}
                </td>
                <td style="text-align:right">
                  <div style="display:inline-flex;gap:8px;align-items:center">
                    {#if isOutOfSync(node) && !$session.readOnly && node.ip}
                      <button
                        class="btn sm primary"
                        type="button"
                        style="min-width:auto;height:30px;padding:0 11px"
                        disabled={syncingIp === node.ip}
                        on:click={() => void syncRowNow(node)}
                      >{syncingIp === node.ip ? 'Syncing…' : 'Sync now'}</button>
                    {/if}
                    <button
                      class="btn sm"
                      type="button"
                      style="min-width:auto;height:30px;padding:0 11px"
                      disabled={$session.readOnly}
                      on:click={() => openManage(node)}
                    >Manage</button>
                    <button
                      class="btn sm danger"
                      type="button"
                      style="min-width:auto;height:30px;padding:0 11px"
                      disabled={$session.readOnly}
                      on:click={() => openRemoveModal(node)}
                    >Remove</button>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <div class="mcard-list">
        {#each addedRouters as node}
          <div class="mcard">
            <div class="mcard-h">
              <div class="cname" style="min-width:0">
                <span class="mi"><Icon name="d-router" size={17} /></span>
                <span><b>{node.name || node.ip || 'Router'}</b><small class="mono">{node.ip || '—'}</small></span>
              </div>
              <span class="statechip {node.role === 'controller' ? 'st-gw' : node.mode === 'monitor' ? 'st-sched' : 'st-ok'}">{routerModeLabel(node)}</span>
            </div>
            <div class="mcard-meta">
              <span>Link: {node.signal != null && node.signal !== '' ? `Wireless (${node.signal} dBm)` : (node.backhaul === 'wireless' ? 'Wireless' : 'Wired')}</span>
              {#if isOutOfSync(node)}
                <span class="statechip st-paused">Out of sync</span>
              {/if}
              {#if node.ip && updateByIp.get(node.ip)?.hasUpdate}
                <span class="statechip st-sched">Update {updateByIp.get(node.ip)?.availableVersion.replace(/-r?\d+$/, '')}</span>
              {/if}
            </div>
            <div class="mcard-actions">
              {#if isOutOfSync(node) && !$session.readOnly && node.ip}
                <button class="btn sm primary" type="button" disabled={syncingIp === node.ip} on:click={() => void syncRowNow(node)}>
                  {syncingIp === node.ip ? 'Syncing…' : 'Sync now'}
                </button>
              {/if}
              <button
                class="btn sm"
                type="button"
                disabled={$session.readOnly}
                on:click={() => openManage(node)}
              >Manage</button>
              <button
                class="btn sm danger"
                type="button"
                disabled={$session.readOnly}
                on:click={() => openRemoveModal(node)}
              >Remove</button>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<Modal
  open={joinModalOpen}
  title={joinStep === 'adopt' ? 'Adopt router (Wired Access Point)' : joinStep === 'monitor_conflict' ? 'Resolve Monitored AP IP conflict' : 'Add router to mesh'}
  busy={joining}
  onConfirm={() => { if (joinStep === 'adopt') void runAdoptJoin(); }}
  onCancel={cancelJoinModal}
>
  {#if joinStep === 'choose'}
    <p style="margin:0 0 12px">Choose how this router should join <b>{joinPreview?.mesh_id || 'mesh'}</b>:</p>
    <div class="ro-box" style="width:100%;margin-bottom:12px">
      <div class="ro-row">
        <span class="ro-tag">Adopt</span>
        <span class="ro-sub">Syncs Gateway’s {joinPreview?.ssids_count || 1} Main Wi-Fi SSID(s), country, timezone, NTP, and 802.11r roaming into Wired Access Point mode.</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">Monitor</span>
        <span class="ro-sub">Adds this router as a Monitored AP without changing its routing, Wi-Fi SSIDs, or firewall settings.</span>
      </div>
    </div>
    <label style="display:flex;align-items:flex-start;gap:9px;font-size:13px;color:var(--ink-dim);cursor:pointer">
      <input type="checkbox" bind:checked={monitorSyncTimeAndCountry} style="margin-top:2px" />
      <span>
        <b>For Monitored AP:</b> Auto-sync clock (Gateway NTP) &amp; Wi-Fi country (<span class="mono">{joinPreview?.country || 'Gateway'}</span>) with the Gateway
      </span>
    </label>
  {:else if joinStep === 'monitor_conflict'}
    <div class="caution" style="margin-bottom:12px">
      <Icon name="i-warn" size={18} />
      <span>
        This router’s IP (<span class="mono">{joinPreview?.current_ip}</span>) conflicts with the Gateway network
        ({conflictText(joinPreview?.ip_conflict || '')}). Assign a conflict-free IP before connecting.
      </span>
    </div>
    <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
        <label class="lbl" for="beacon-monitor-ip">Monitored AP LAN IP</label>
        {#if joinPreview}
          {@const jp = joinPreview}
          <button
            class="btn sm"
            type="button"
            on:click={() => { monitorIp = pickNextFreeMeshIp(jp.main_ip, jp.mask, jp.used_ips); }}
          >Auto-assign ({jp.suggested_ip})</button>
        {/if}
      </div>
      <input id="beacon-monitor-ip" type="text" class="mono" bind:value={monitorIp} disabled={joining} style="width:100%" />
      {#if monitorIpConflict !== 'ok'}
        <span class="hint" style="color:var(--crit)">{conflictText(monitorIpConflict)}</span>
      {/if}
    </div>
  {:else}
    {@const alreadyAp = Boolean(joinPreview?.already_ap_mode || apState?.currentMode === 'wired_ap')}
    {#if alreadyAp}
      <div class="statechip st-ok" style="margin-bottom:10px">Already in AP mode</div>
    {/if}

    <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
      <label class="lbl" for="beacon-ap-proto">Access Point IP</label>
      <select id="beacon-ap-proto" bind:value={apProto} disabled={joining} style="width:100%">
        <option value="static">Fixed IP (Recommended)</option>
        <option value="dhcp">Automatic (DHCP from Gateway)</option>
      </select>
    </div>

    {#if apProto === 'static'}
      <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <label class="lbl" for="beacon-ap-ip">AP LAN IP</label>
          <div style="display:flex;gap:6px">
            {#if !editApIp}
              <button class="btn sm ghost" type="button" on:click={() => (editApIp = true)} title="Edit LAN IP">✎ Edit</button>
            {/if}
            {#if joinPreview && adoptIpConflict !== 'ok'}
              {@const jp = joinPreview}
              <button class="btn sm" type="button" on:click={() => { apIp = jp.suggested_ip; editApIp = true; }}>Auto-assign</button>
            {/if}
          </div>
        </div>
        <input id="beacon-ap-ip" type="text" class="mono" bind:value={apIp} readonly={!editApIp} disabled={joining} style="width:100%" />
        {#if !isIpv4(apIp.trim())}
          <span class="hint" style="color:var(--crit)">Enter a valid IPv4 address.</span>
        {:else if adoptIpConflict !== 'ok'}
          <span class="hint" style="color:var(--crit)">{conflictText(adoptIpConflict)}</span>
        {/if}
      </div>

      <div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <label class="lbl" for="beacon-ap-gw">Gateway IP</label>
          {#if !editApGw}
            <button class="btn sm ghost" type="button" on:click={() => (editApGw = true)} title="Edit Gateway IP">✎ Edit</button>
          {/if}
        </div>
        <input id="beacon-ap-gw" type="text" class="mono" bind:value={apGw} readonly={!editApGw} disabled={joining} style="width:100%" />
        {#if adoptGwDiffers}
          <label class="hint" style="color:var(--warn);display:flex;gap:6px;align-items:flex-start">
            <input type="checkbox" bind:checked={allowForeignGw} style="margin-top:2px" />
            <span>Not this mesh's Gateway ({joinPreview?.main_ip}); confirm to keep unreachable custom gateway.</span>
          </label>
        {/if}
      </div>
    {/if}

    <div class="ro-box" style="width:100%;margin-top:8px">
      <div class="ro-row">
        <span class="ro-tag">{alreadyAp ? '✓ Already set' : '⚙ Will change'}</span>
        <span class="ro-sub">DHCPv4 off, IPv6 RA / DHCPv6 / NDP off, WAN disabled &amp; firewall stopped</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">⚙ Will sync</span>
        <span class="ro-sub">Wi-Fi ({(joinPreview?.ssid_names || []).join(', ') || 'Main SSID'}), country ({joinPreview?.country || 'auto'}), 802.11r, usteer, Gateway NTP &amp; timezone</span>
      </div>
      <div class="ro-row">
        <span class="ro-tag">Pre-Adopt</span>
        <span class="ro-sub">Saves pre-Adopt UCI backup on router (non-conflicting restore supported on Remove/Leave)</span>
      </div>
    </div>
  {/if}

  <div slot="actions" style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;width:100%">
    {#if joinStep === 'choose'}
      <button class="btn primary" type="button" disabled={joining} on:click={() => { joinStep = 'adopt'; }}>Adopt</button>
      <button class="btn" type="button" disabled={joining} on:click={() => void runMonitorJoin(false)}>
        {joining ? 'Adding…' : 'Monitor'}
      </button>
      <button class="btn" type="button" disabled={joining} on:click={cancelJoinModal}>Cancel</button>
    {:else if joinStep === 'monitor_conflict'}
      <button class="btn primary" type="button" disabled={joining || monitorIpConflict !== 'ok' || !isIpv4(monitorIp.trim())} on:click={() => void runMonitorJoin(true)}>
        {joining ? 'Applying…' : 'Assign IP & Add Monitor'}
      </button>
      <button class="btn" type="button" disabled={joining} on:click={cancelJoinModal}>Cancel</button>
    {:else}
      <button class="btn primary" type="button" disabled={joining || adoptInvalid} on:click={() => void runAdoptJoin()}>
        {joining ? 'Adding…' : Boolean(joinPreview?.already_ap_mode || apState?.currentMode === 'wired_ap') ? 'Continue with existing' : 'Add to Mesh'}
      </button>
      <button class="btn" type="button" disabled={joining} on:click={cancelJoinModal}>Cancel</button>
    {/if}
  </div>
</Modal>

<LuciMap
  maxWidth="none"
  rows={[
    { what: 'Add another router / Join an existing mesh', luci: 'Network → Wireless (flux-mesh rpcd)', config: 'flux.mesh status / preview_join / join' },
    { what: 'Wired Access Point conversion', luci: 'Network → Interfaces / DHCP and DNS', config: '/etc/config/network / dhcp' },
    { what: 'Mesh Wi-Fi & AP Operation Mode', luci: 'Network → Wireless / Interfaces', config: '/etc/config/wireless · /etc/config/system' }
  ]}
/>
{/if}

<style>
  .beacons-master {
    display: grid;
    grid-template-columns: 235px minmax(0, 1fr);
    gap: 16px;
    align-items: start;
  }
  .beacon-side {
    position: sticky;
    top: 74px;
    max-height: calc(100vh - 96px);
    overflow-y: auto;
  }
  .beacon-main {
    min-width: 0;
  }
  @media (max-width: 900px) {
    .beacons-master {
      grid-template-columns: 1fr;
    }
    .beacon-side {
      position: static;
      max-height: none;
    }
  }
</style>

<Modal
  open={Boolean(removeTarget)}
  title={removeTarget ? `Remove ${removeTarget.name || removeTarget.ip}?` : 'Remove beacon?'}
  busy={removingBeacon}
  danger={true}
  confirmLabel={removingBeacon ? 'Removing…' : 'Remove Beacon'}
  onConfirm={confirmRemoveBeacon}
  onCancel={() => { if (!removingBeacon) removeTarget = null; }}
>
  {#if removeTarget}
    <p class="hint" style="margin:0 0 12px">
      {#if removeTarget.mode === 'monitor'}
        Clears mesh monitoring membership for <b class="mono">{removeTarget.ip}</b> while keeping its standalone router/Wi-Fi settings untouched.
      {:else}
        Leaves the mesh on <b class="mono">{removeTarget.ip}</b> and stops advertising mesh membership. If unreachable, Gateway drops its stale entry immediately.
      {/if}
    </p>
    {#if removeTarget.mode !== 'monitor'}
      <label class="followlbl" style="display:flex;align-items:flex-start;gap:8px;font-size:13.5px">
        <input type="checkbox" bind:checked={removeRestoreSnapshot} style="margin-top:3px" />
        <span>Restore pre-Adopt router settings (firewall, DHCP &amp; Wi-Fi) — always preserves a non-conflicting LAN IP if connected to Gateway.</span>
      </label>
    {/if}
  {/if}
</Modal>
