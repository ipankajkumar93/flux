<script lang="ts">
  import { nodeBadge, nodeKindOf } from '../lib/fleet';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import MeshMembershipBanner from '../components/MeshMembershipBanner.svelte';
  import Modal from '../components/Modal.svelte';
  import { LEAVE_NETWORK } from '../lib/leaveNetwork';
  import LuciMap from '../components/LuciMap.svelte';
  import ApDetailPage from '../components/ApDetailPage.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import { applyWiredAp, finalizeApServices, loadApState, type ApState } from '../lib/apMode';
  import { nodeNameOf, noteNodeNames } from '../lib/nodeNames';
  import { autoAuthenticateBeacons, beaconAuthStates, getBeaconAuthState, getBeaconClient } from '../lib/beaconSession';
  import { startRollbackConfirm } from '../lib/confirm';
  import { checkBeaconIpConflict, generateSyncKey, isValidPairingPin, isValidSyncKey, joinSecretKind, pickNextFreeMeshIp, unwrapJoinCodeEnvelope, wrapJoinCodeFm4 } from '../lib/meshCrypto';
  import {
    meshSyncState,
    reconcileOutOfSyncNodes,
    removeBeaconFromNetwork,
    syncSingleAdoptedBeacon,
    type ManagedBeacon
  } from '../lib/meshSync';
  import { getBoard } from '../lib/net';
  import { setPassword } from '../lib/system';
  import { enableGatewayNtpServer, ensureRouterClockSynced, type ClockSyncResult } from '../lib/timeSync';
  import {
    bumpDeviceConfig,
    go,
    returnFromSignIn,
    pendingSignInReturn,
    pendingHealthOrigin,
    pendingHealthTargetIp,
    pendingManageBeaconIp,
    session
  } from '../lib/stores';
  import { limitedDeviceCount, loadRouterControls, removeRouterLimits, type RouterControls } from '../lib/fleetControls';
  import { toast } from '../lib/toast';
  import { call, confirmAdminPassword, getVolatileAuthCreds } from '../lib/ubus';
  import { isIpv4 } from '../lib/validate';
  import { fleetUpdateState, pendingUpdateSummary, refreshFleetUpdateChecks } from '../lib/update';

  $: updateByIp = new Map($fleetUpdateState.routers.map((r) => [r.ip, r]));

  interface MeshStatus {
    role?: string;
    backhaul?: string;
    roaming?: boolean;
    mode?: string;
    pin?: string | undefined;
    join_code?: string | undefined;
    join_code_iat?: number | undefined;
    pin_missing?: boolean;
    profile_rev?: string;
    ntp_server_ready?: boolean;
    gateway_ip?: string;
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
    online?: boolean;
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
  let hasLoadedOnce = false;
  let refreshingNodes = false;
  let autoPollingNodes = false;
  let lastBeaconsUpdatedAt = 0;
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
  let beaconsPollTimer: ReturnType<typeof setInterval> | undefined;
  const BEACONS_POLL_MS = 30_000;

  let managedBeacon: ManagedBeacon | null = null;
  let syncingIp = '';
  let removeTarget: MeshNode | null = null;
  let removeRestoreSnapshot = true;
  let removingBeacon = false;
  /**
   * Internet limits (parental pause/schedule, block, bandwidth) kept on the router being removed.
   * They stay by default: removing a router must never quietly lift a child's block.
   */
  let removeLimits: { state: 'none' | 'loading' | 'ok' | 'unknown'; controls: RouterControls | null } = { state: 'none', controls: null };
  let removeAlsoLimits = false;

  let joinCodeInput = '';
  let joinPinInput = '';
  let joinInputEl: HTMLInputElement | null = null;
  let joinPinEl: HTMLInputElement | null = null;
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

  // Monitor IP conflict + default-ON clock/country & password sync state
  let monitorIp = '192.168.1.2';
  let monitorSyncTimeAndCountry = true;
  let syncGatewayPassword = true;
  let gatewaySyncPasswordInput = '';

  $: isAgent = meshStatus?.role === 'agent';
  /** A Monitored AP is only watched by the Gateway: it is in the Gateway's network, not in its mesh. */
  $: isMonitoredAgent = isAgent && meshStatus?.mode === 'monitor';
  // Memory-only: after a page reload the session survives but the password does not.
  let credsTick = 0;
  $: gatewayAuthPw = $session && credsTick >= 0 ? (getVolatileAuthCreds()?.password || '') : '';
  let reauthPw = '';
  let reauthBusy = false;
  async function useAdminPassword() {
    if (!reauthPw || reauthBusy) return;
    reauthBusy = true;
    try {
      if (await confirmAdminPassword(reauthPw)) { reauthPw = ''; credsTick++; }
      else toast('That password is not correct for this router.', 'error');
    } finally {
      reauthBusy = false;
    }
  }
  // Password-sync join codes (FM4P) are locked with a random sync key held only in this tab's
  // memory; the 8-digit PIN travels inside the envelope. Without the password: plain FM3 + PIN.
  /** How the new router signs in: chosen first, so the card never opens on an unexplained checkbox. */
  let pairMode: '' | 'auto' | 'pin' = '';
  $: includeAdminPw = pairMode === 'auto';
  /** The auto mode needs the admin password in memory; until then no code is shown for it. */
  $: codesReady = pairMode === 'pin' || (pairMode === 'auto' && Boolean(gatewayAuthPw));
  let syncKey = '';
  let showSyncKey = false;
  function freshSyncKey() {
    try { syncKey = generateSyncKey(); } catch { syncKey = ''; }
  }
  $: if (meshStatus?.role === 'controller' && !syncKey) freshSyncKey();
  $: useFm4 = includeAdminPw && Boolean(meshStatus?.join_code && meshStatus?.pin && gatewayAuthPw && syncKey);
  $: displayedJoinCode = useFm4
    ? safeWrapFm4(meshStatus?.join_code ?? '', meshStatus?.pin ?? '', gatewayAuthPw, syncKey)
    : (meshStatus?.join_code || '');
  function safeWrapFm4(code: string, pin: string, pw: string, key: string): string {
    try { return wrapJoinCodeFm4(code, pin, pw, key); } catch { return code; }
  }
  // Neutral until a code is pasted: FM4P codes need the Sync key, FM3 codes the Pairing PIN.
  let joinSecret: 'sync_key' | 'pin' | 'unknown' = 'unknown';
  $: joinSecret = joinCodeInput.trim() ? joinSecretKind(joinCodeInput) : 'unknown';
  const SECRET_UI = {
    sync_key: { label: 'Sync key', noun: 'sync key', placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX', inputmode: 'text', maxlength: 29 },
    pin: { label: '8-digit Pairing PIN', noun: 'Pairing PIN', placeholder: '8-digit PIN', inputmode: 'numeric', maxlength: 8 },
    unknown: { label: 'Sync key or Pairing PIN', noun: 'sync key or PIN', placeholder: 'Paste the Join code first', inputmode: 'text', maxlength: 29 }
  } as const;
  $: secretUi = SECRET_UI[joinSecret];
  // Names render through the shared store so a rename anywhere shows up here at once.
  $: addedRouters = meshNodes.filter((n) => !n.self).map((n) => ({ ...n, name: $nodeNameOf(n.ip, n.name) }));
  $: visibleRouters = isAgent
    ? (() => {
        const gws = addedRouters.filter((n) => n.role === 'controller');
        if (gws.length > 0) return [gws[0]!]; // length checked on the line above
        const gwIp = meshStatus?.gateway_ip || apState?.lanGateway || '';
        return gwIp
          ? [{ name: $nodeNameOf(gwIp, 'Gateway'), ip: gwIp, role: 'controller', mode: 'adopt', backhaul: meshStatus?.backhaul || 'wired', online: true }]
          : [];
      })()
    : addedRouters;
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
    if (kind === 'gateway') return 'Matches the Gateway address — will cause an immediate network conflict.';
    if (kind === 'peer') return 'Already used by another beacon on this network.';
    return '';
  }

  /** Pure: an Adopted AP whose synced revision differs, or that a sync marked out of sync. */
  function outOfSync(n: MeshNode, gwRev: string, outIps: string[]): boolean {
    if (n.mode === 'monitor' || n.role === 'controller') return false;
    return Boolean(gwRev && n.profile_rev && n.profile_rev !== gwRev) || Boolean(n.ip && outIps.includes(n.ip));
  }
  function isOutOfSync(n: MeshNode): boolean {
    return outOfSync(n, gatewayRev, $meshSyncState.outOfSyncIps);
  }

  interface NodeStatus { label: string; cls: string; title: string }
  /**
   * Every state of a router except its Mode, in one place (table and phone cards both use it).
   */
  function nodeStatuses(
    n: MeshNode,
    ctx: { auth: typeof $beaconAuthStates; syncing: string; updates: typeof updateByIp; gwRev: string; outIps: string[] }
  ): NodeStatus[] {
    const { auth, syncing } = ctx;
    const out: NodeStatus[] = [];
    if (n.online === false) out.push({ label: 'Offline', cls: 'st-paused', title: 'Not answering on the network.' });
    else out.push({ label: 'Online', cls: 'st-ok', title: 'Answering on the network.' });
    if (isAgent || n.role === 'controller' || !n.ip) return out;
    if (syncing === n.ip) out.push({ label: 'Syncing…', cls: 'st-sched', title: 'Sending the Gateway Wi-Fi to this router.' });
    else if (n.mode !== 'monitor') {
      out.push(outOfSync(n, ctx.gwRev, ctx.outIps)
        ? { label: 'Out of sync', cls: 'st-paused', title: 'Its Wi-Fi differs from the Gateway. Use Sync now.' }
        : { label: 'In sync', cls: 'st-ok', title: 'Same Wi-Fi as the Gateway.' });
    }
    if (n.online !== false && !auth[n.ip]?.authenticated) {
      out.push({ label: 'Not signed in', cls: 'st-sched', title: 'Open Manage to sign in; needed to sync and to show its devices.' });
    }
    const upd = ctx.updates.get(n.ip);
    if (upd?.hasUpdate) out.push({ label: `Update ${upd.availableVersion.replace(/-r?\d+$/, '')}`, cls: 'st-sched', title: 'A newer Flux is available for this router.' });
    return out;
  }

  // Every input is named here, so the Status column updates whenever any of them changes.
  $: statusCtx = { auth: $beaconAuthStates, syncing: syncingIp, updates: updateByIp, gwRev: gatewayRev, outIps: $meshSyncState.outOfSyncIps };
  $: statusesByIp = new Map(visibleRouters.map((n) => [n.ip || n.name || '', nodeStatuses(n, statusCtx)]));

  function openManage(n: MeshNode) {
    if (isAgent) { toast('Only the Gateway can manage other routers in the network.', 'info'); return; }
    if (!n.ip) { toast('Beacon has no IP address yet', 'error'); return; }
    managedBeacon = {
      ip: n.ip,
      ...(n.name !== undefined ? { name: n.name } : {}),
      ...(n.role !== undefined ? { role: n.role } : {}),
      ...(n.mode !== undefined ? { mode: n.mode } : {}),
      ...(n.backhaul !== undefined ? { backhaul: n.backhaul } : {}),
      ...(n.signal !== undefined ? { signal: n.signal } : {}),
      ...(n.profile_rev !== undefined ? { profile_rev: n.profile_rev } : {})
    };
  }

  function openRemoveModal(n: MeshNode) {
    removeTarget = n;
    removeRestoreSnapshot = false;
    removeAlsoLimits = false;
    removeLimits = { state: 'none', controls: null };
    if (!isAgent && n.ip) void loadRemoveLimits(n.ip);
  }

  async function loadRemoveLimits(ip: string) {
    if (!getBeaconAuthState(ip).authenticated) { removeLimits = { state: 'unknown', controls: null }; return; }
    removeLimits = { state: 'loading', controls: null };
    try {
      const controls = await loadRouterControls(ip, getBeaconClient(ip));
      if (removeTarget?.ip === ip) removeLimits = { state: 'ok', controls };
    } catch {
      if (removeTarget?.ip === ip) removeLimits = { state: 'unknown', controls: null };
    }
  }
  $: removeLimitCount = limitedDeviceCount(removeLimits.controls ?? undefined);

  async function confirmRemoveBeacon() {
    if (!removeTarget || removingBeacon) return;
    removingBeacon = true;
    try {
      if (isAgent) {
        const restore = meshStatus?.mode !== 'monitor' && removeRestoreSnapshot;
        await call('flux.mesh', 'leave', { restore_snapshot: restore }, { retries: 0 });
        toast(LEAVE_NETWORK.left(restore), 'success');
        managedBeacon = null;
        removeTarget = null;
        await load(true);
        return;
      }
      if (!removeTarget.ip) return;
      // Clear limits first, while the session to that router still exists.
      if (removeAlsoLimits && removeLimits.controls) {
        await removeRouterLimits(removeLimits.controls, getBeaconClient(removeTarget.ip));
        const left = limitedDeviceCount(await loadRouterControls(removeTarget.ip, getBeaconClient(removeTarget.ip)));
        if (left) throw new Error(`Limits for ${left} device(s) are still on ${removeTarget.name || removeTarget.ip}; the router was not removed.`);
      }
      const res = await removeBeaconFromNetwork({
        ip: removeTarget.ip,
        ...(removeTarget.name !== undefined ? { name: removeTarget.name } : {}),
        ...(removeTarget.mode !== undefined ? { mode: removeTarget.mode } : {}),
        restoreSnapshot: removeRestoreSnapshot,
        gatewayIp: apState?.lanIp || '',
        gatewayMask: apState?.lanNetmask || '255.255.255.0',
        usedIps: meshNodes.map((x) => x.ip || '').filter(Boolean)
      });
      toast(res.message, res.gatewayRemoved ? (res.remoteCleared ? 'success' : 'info') : 'error');
      if (managedBeacon?.ip === removeTarget.ip && res.gatewayRemoved) managedBeacon = null;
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
        toast(res.error || 'Open Manage to sign in to this beacon first, then click Sync Wi-Fi.', 'info');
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

  let lastNodesSig = '';
  let didInitialDeepScan = false;

  function nodesSignature(nodes: MeshNode[]): string {
    return nodes
      .map((n) => `${n.ip || ''}|${n.name || ''}|${n.role || ''}|${n.mode || ''}|${n.backhaul || ''}|${n.signal ?? ''}|${n.online !== false}|${n.profile_rev || ''}`)
      .sort()
      .join(';');
  }

  async function enrichLivePeerHostnames(nodes: MeshNode[]): Promise<MeshNode[]> {
    const peerIps = nodes.filter((n) => !n.self && n.ip && n.online !== false).map((n) => String(n.ip));
    if (!peerIps.length) return nodes;
    await autoAuthenticateBeacons(peerIps).catch(() => {});
    const liveByIp = new Map<string, { name?: string; mode?: string; profile_rev?: string; backhaul?: string }>();
    await Promise.all(
      peerIps.map(async (ip) => {
        if (!getBeaconAuthState(ip).authenticated) return;
        try {
          const bClient = getBeaconClient(ip);
          const [b, st] = await Promise.all([
            getBoard(bClient).catch(() => null),
            bClient.call<MeshStatus>('flux.mesh', 'status', {}, { retries: 0 }).catch(() => null)
          ]);
          const entry: { name?: string; mode?: string; profile_rev?: string; backhaul?: string } = {};
          if (b?.hostname) entry.name = String(b.hostname);
          if (st?.mode) entry.mode = String(st.mode);
          if (st?.profile_rev !== undefined) entry.profile_rev = String(st.profile_rev || '');
          if (st?.backhaul) entry.backhaul = String(st.backhaul);
          if (Object.keys(entry).length) liveByIp.set(ip, entry);
        } catch {
          /* keep mDNS discovery fields */
        }
      })
    );
    if (!liveByIp.size) return nodes;
    return nodes.map((n) => (n.ip && liveByIp.has(n.ip) ? { ...n, ...liveByIp.get(n.ip) } : n));
  }

  async function load(forceRefresh = false, silent = false) {
    if (forceRefresh && !silent) {
      refreshingNodes = true;
    } else if (forceRefresh && silent) {
      autoPollingNodes = true;
    } else if (!hasLoadedOnce && !silent) {
      loading = true;
    }
    let needInitialDeepScan = false;
    try {
      const clk = await ensureRouterClockSynced({ readOnly: Boolean($session.readOnly) });
      clockBanner = clk.status === 'ok' || clk.status === 'corrected' ? null : clk;
      if (clk.status === 'corrected' && !silent) toast(clk.message, 'info');

      const res = await call<MeshStatus>('flux.mesh', 'status', {}, { retries: 0 });
      meshInstalled = true;
      meshStatus = res ?? {};
      const [infoRes, nodesRes, apRes] = await Promise.all([
        call<MeshInfo>('flux.mesh', 'info', {}, { retries: 0 }).catch(() => ({})),
        call<{ nodes?: MeshNode[] }>(
          'flux.mesh',
          'nodes',
          forceRefresh ? { refresh: true } : {},
          { retries: 0, timeoutMs: forceRefresh ? 25_000 : 20_000 }
        ).catch(() => null),
        loadApState().catch(() => null)
      ]);
      meshInfo = infoRes ?? {};
      let nextNodes = Array.isArray(nodesRes?.nodes) ? nodesRes.nodes : (hasLoadedOnce ? meshNodes : []);
      if (nodesRes === null && forceRefresh && !silent) {
        toast('Beacon scan timed out — keeping previous list', 'info');
      }
      if (forceRefresh && meshStatus?.role !== 'agent' && nextNodes.length > 0) {
        nextNodes = await enrichLivePeerHostnames(nextNodes);
      }
      const nextSig = nodesSignature(nextNodes);
      const changed = Boolean(lastNodesSig && nextSig !== lastNodesSig);
      lastNodesSig = nextSig;
      meshNodes = nextNodes;
      noteNodeNames(nextNodes);
      apState = apRes;
      lastBeaconsUpdatedAt = Date.now();

      if (
        !forceRefresh &&
        !didInitialDeepScan &&
        (meshStatus?.role === 'controller' || meshStatus?.role === 'agent')
      ) {
        didInitialDeepScan = true;
        needInitialDeepScan = true;
      }

      if (managedBeacon?.ip) {
        const refreshed = meshNodes.find((n) => n.ip === managedBeacon?.ip && !n.self);
        if (refreshed) {
          managedBeacon = {
            ip: refreshed.ip || managedBeacon.ip,
            ...(refreshed.name !== undefined ? { name: refreshed.name } : {}),
            ...(refreshed.role !== undefined ? { role: refreshed.role } : {}),
            ...(refreshed.mode !== undefined ? { mode: refreshed.mode } : {}),
            ...(refreshed.backhaul !== undefined ? { backhaul: refreshed.backhaul } : {}),
            ...(refreshed.signal !== undefined ? { signal: refreshed.signal } : {}),
            ...(refreshed.profile_rev !== undefined ? { profile_rev: refreshed.profile_rev } : {})
          };
        }
      }

      if (changed) bumpDeviceConfig();

      if (meshStatus?.role !== 'agent') {
        reconcileOutOfSyncNodes(meshNodes, String(meshStatus?.profile_rev || ''));
      }
      const deepIp = $pendingManageBeaconIp;
      if (deepIp) {
        const hit = meshStatus?.role !== 'agent' ? meshNodes.find((n) => n.ip === deepIp && !n.self && n.role !== 'controller') : undefined;
        pendingManageBeaconIp.set(null);
        if (hit) openManage(hit);
      }
      if (apState && !forceRefresh) {
        apProto = apState.lanProto === 'dhcp' ? 'dhcp' : 'static';
        apIp = suggestSatIp(apState.lanIp);
        apGw = apState.lanGateway || suggestGw(apIp);
      }
      startRotationTicker();
      if (!$session.readOnly && meshStatus?.role !== 'agent') {
        void refreshFleetUpdateChecks({ forceRefresh: forceRefresh && !silent }).catch(() => {});
      }
    } catch {
      if (!silent && !hasLoadedOnce) {
        meshInstalled = false;
        meshStatus = null;
        meshInfo = {};
        meshNodes = [];
        apState = null;
      }
    } finally {
      hasLoadedOnce = true;
      loading = false;
      refreshingNodes = false;
      autoPollingNodes = false;
    }
    if (needInitialDeepScan && !joinModalOpen && !removeTarget) {
      void load(true, true);
    }
  }

  onMount(() => {
    void load(false);
    beaconsPollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (meshStatus?.role === 'standalone') return;
      if (!joinModalOpen && !removeTarget && !refreshingNodes && !loading) {
        void load(true, true);
      }
    }, BEACONS_POLL_MS);
  });
  onDestroy(() => {
    clearInterval(rotateTimer);
    clearInterval(beaconsPollTimer);
  });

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

  function applyPastedValue(which: 'code' | 'pin', raw: string) {
    const clean = raw.trim();
    if (!clean) {
      toast('Clipboard is empty', 'info');
      return;
    }
    if (which === 'code') {
      joinCodeInput = clean.replace(/\s+/g, '');
      toast('Pasted Join code', 'success');
    } else if (joinSecretKind(joinCodeInput) === 'sync_key') {
      joinPinInput = clean.toUpperCase().replace(/\s+/g, '').slice(0, 29);
      toast('Pasted sync key', 'success');
    } else {
      const digits = clean.replace(/\D+/g, '').slice(0, 8);
      joinPinInput = digits || clean.slice(0, 8);
      toast('Pasted 8-digit PIN', 'success');
    }
  }

  async function pasteFromClipboard(which: 'code' | 'pin') {
    if ($session.readOnly || joining || promoting || previewingJoin) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        const txt = await navigator.clipboard.readText();
        applyPastedValue(which, txt);
        return;
      }
    } catch {
      // Clipboard API requires HTTPS/permission; focus and select so Ctrl+V/Cmd+V replaces cleanly
    }
    const el = which === 'code' ? joinInputEl : joinPinEl;
    if (el) {
      el.focus();
      el.select();
    }
    toast('Clipboard blocked over HTTP — press Ctrl+V (or Cmd+V) to replace', 'info');
  }

  function onPasteEvent(which: 'code' | 'pin', e: ClipboardEvent) {
    const txt = e.clipboardData?.getData('text');
    if (txt == null) return;
    e.preventDefault();
    applyPastedValue(which, txt);
  }

  async function rotatePinAndCode() {
    if ($session.readOnly || rotatingPin) return;
    rotatingPin = true;
    try {
      const r = await call<{ ok?: boolean; pin?: string; join_code?: string; join_code_iat?: number }>('flux.mesh', 'rotate_pin', {}, { retries: 0 });
      if (r?.ok) {
        meshStatus = { ...meshStatus, pin: r.pin, join_code: r.join_code, join_code_iat: r.join_code_iat, pin_missing: false };
        codeCountdown = 30;
        freshSyncKey();
        toast('New pairing PIN, sync key and Join code generated', 'success');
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
    if (joinSecretKind(codeVal) === 'sync_key') {
      if (!isValidSyncKey(pinVal)) {
        toast('Enter the 20-character sync key shown on the Gateway', 'error');
        return;
      }
    } else if (meshInfo?.pin_crypto !== false && !isValidPairingPin(pinVal)) {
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

      const unwrapped = unwrapJoinCodeEnvelope(codeVal, pinVal);
      if (!unwrapped.ok) {
        toast(unwrapped.message || "That join code or PIN isn't valid", 'error');
        return;
      }

      const p = await call<JoinPreview>('flux.mesh', 'preview_join', { code: unwrapped.joinCode, pin: unwrapped.pin || pinVal }, { retries: 0 }).catch(() => null);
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
      // Only the Gateway's own password (carried inside an FM4P code) may be pre-filled. Falling
      // back to this router's sign-in password labelled it "Gateway password" and re-set root to the
      // value it already had (seen on hardware: "password for root changed" with no real sync).
      gatewaySyncPasswordInput = unwrapped.gwPassword || '';
      syncGatewayPassword = Boolean(gatewaySyncPasswordInput);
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

    const unwrapped = unwrapJoinCodeEnvelope(codeVal, pinVal);
    if (!unwrapped.ok) { toast(unwrapped.message || "That join code or PIN isn't valid", 'error'); return; }

    joining = true;
    try {
      const r = await call<{ ok?: boolean; message?: string }>(
        'flux.mesh',
        'join',
        {
          code: unwrapped.joinCode,
          pin: unwrapped.pin || pinVal,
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
      if (syncGatewayPassword && gatewaySyncPasswordInput.length > 0) {
        try {
          await setPassword(gatewaySyncPasswordInput);
        } catch (pwErr: any) {
          toast(`Joined, but password sync failed: ${pwErr?.message || 'error'}`, 'error');
        }
      }

      if (changingIp && joinPreview) {
        await call('uci', 'set', { config: 'network', section: 'lan', values: { ipaddr: nextIp, netmask: joinPreview.mask || '255.255.255.0' } });
        await call('uci', 'apply', { rollback: true, timeout: 90 });
        joinModalOpen = false;
        joinCodeInput = '';
        joinPinInput = '';
        startRollbackConfirm('Monitored AP LAN IP change', {
          timeout: 90,
          newIp: nextIp,
          onKeep: () => {
            void call('flux.mesh', 'status', {}, { retries: 0 }).catch(() => {});
            void load(true);
          },
          onRevert: load
        });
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
      if (!isIpv4(cleanIp)) { toast('Enter a valid router address', 'error'); return; }
      if (cleanGw && !isIpv4(cleanGw)) { toast('Enter a valid Gateway address', 'error'); return; }
    }

    const unwrapped = unwrapJoinCodeEnvelope(codeVal, pinVal);
    if (!unwrapped.ok) { toast(unwrapped.message || "That join code or PIN isn't valid", 'error'); return; }

    joining = true;
    try {
      const r = await call<{ ok?: boolean; ssid?: string; message?: string }>(
        'flux.mesh',
        'join',
        { code: unwrapped.joinCode, pin: unwrapped.pin || pinVal, monitor: false, ntp_sync: true, country_sync: true },
        { retries: 0 }
      );
      if (!r || !r.ok) {
        toast(r?.message || "That join code isn't valid", 'error');
        return;
      }
      if (syncGatewayPassword && gatewaySyncPasswordInput.length > 0) {
        try {
          await setPassword(gatewaySyncPasswordInput);
        } catch (pwErr: any) {
          toast(`Adopted, but password sync failed: ${pwErr?.message || 'error'}`, 'error');
        }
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
          ...(newIp !== undefined ? { newIp } : {}),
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
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>Centralized management, adoption, and health monitoring for all access points across your network.</p>
  </div>
</div>

{#if managedBeacon}
  <div class="beacons-master">
    <aside class="panel beacon-side" aria-label="Beacons list">
      <div class="panel-h">
        <h2>Beacons <span class="cnt-pill">{visibleRouters.length}</span></h2>
      </div>
      <div class="panel-b devlist" style="padding:10px;gap:6px">
        {#each visibleRouters as node}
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
                <span class={nodeBadge(nodeKindOf(node.role, node.mode))}>{routerModeLabel(node)}</span>
                {#if node.online === false}
                  <span class="statechip st-paused">Offline</span>
                {/if}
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
        backLabel={$pendingSignInReturn?.ip === managedBeacon.ip ? 'Back' : 'Beacons'}
        onClose={() => {
          const ip = managedBeacon?.ip ?? '';
          managedBeacon = null;
          returnFromSignIn(ip);
        }}
        onRefreshBeacons={() => load(true, true)}
        onOpenHealth={(ip) => {
          pendingHealthOrigin.set({ route: 'beacons', beaconIp: ip });
          pendingHealthTargetIp.set(ip);
          go('hub-diag', 'health');
        }}
        onAuthSuccess={(ip) => { returnFromSignIn(ip); }}
        onRemoveBeacon={() => {
          if (!managedBeacon) return;
          const match = addedRouters.find((n) => n.ip === managedBeacon?.ip) || {
            ip: managedBeacon.ip,
            ...(managedBeacon.name !== undefined ? { name: managedBeacon.name } : {}),
            ...(managedBeacon.mode !== undefined ? { mode: managedBeacon.mode } : {})
          };
          openRemoveModal(match);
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
      <span class="sub">extend coverage</span>
      {#if showAddRouter && codesReady}
        <AutoRefreshBadge prefix="Code rotates" intervalLabel="{codeCountdown}s" active={true} />
      {/if}
      <button
        class="btn sm {showAddRouter ? '' : 'primary'}"
        type="button"
        aria-expanded={showAddRouter}
        on:click={() => (showAddRouter = !showAddRouter)}
      >{showAddRouter ? 'Hide' : 'Add'}</button>
    </div>
    {#if showAddRouter}
      <div class="panel-b">
      <ol style="margin:0 0 14px;padding-left:20px;line-height:1.9">
        <li>Install Flux + <span class="mono">flux-mesh</span> on the second router.</li>
        <li>Choose below how it should sign in, then open <b>Beacons → Join an existing mesh</b> on it and enter the <b>Join code</b> and the {pairMode === 'pin' ? '8-digit Pairing PIN' : pairMode === 'auto' ? 'Sync key' : 'Sync key or PIN'} (codes expire after 10 minutes).</li>
        <li>Connect an Ethernet cable from any LAN port on this Gateway to the second router.</li>
      </ol>

      <fieldset class="pair-modes">
        <legend class="lbl">How should the new router sign in?</legend>
        <label class="pair-mode" class:sel={pairMode === 'auto'}>
          <input type="radio" name="pair-mode" value="auto" bind:group={pairMode} />
          <span><b>Automatically <span class="statechip st-ok">Recommended</span></b>
            <small>The join code carries this Gateway's admin password, locked with a one-time sync key, so the Gateway can manage the new router straight away.</small></span>
        </label>
        <label class="pair-mode" class:sel={pairMode === 'pin'}>
          <input type="radio" name="pair-mode" value="pin" bind:group={pairMode} />
          <span><b>With a Pairing PIN</b>
            <small>The code carries no password. Use this if the new router has a different password; sign in to it from Beacons afterwards.</small></span>
        </label>
      </fieldset>

      {#if pairMode === 'auto' && !gatewayAuthPw}
        <div class="form-row">
          <span class="lbl">Admin password<small>kept in this tab's memory only</small></span>
          <div class="ctl" style="display:grid;gap:6px">
            <span class="hint">For safety the password is not stored and is gone after a page reload. Enter it to make the code.</span>
            <form class="reauth" on:submit|preventDefault={useAdminPassword}>
              <PasswordInput id="beacon-reauth-pw" bind:value={reauthPw} placeholder="Gateway admin password" autocomplete="current-password" />
              <button class="btn primary" type="submit" disabled={!reauthPw || reauthBusy}>{reauthBusy ? 'Checking…' : 'Use password'}</button>
            </form>
          </div>
        </div>
      {/if}

      {#if codesReady}
      <div class="form-row">
        <label class="lbl" for="beacon-join-code">Join code<small>encrypted · rotates every 30s</small></label>
        <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
          <input
            id="beacon-join-code"
            bind:this={joinCodeEl}
            type="text"
            class="mono"
            readonly
            value={displayedJoinCode}
            style="flex:1 1 0;min-width:0"
          />
          <button
            class="btn icon-only"
            type="button"
            title="Generate fresh Join code &amp; Pairing PIN"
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
            on:click={() => copyText(displayedJoinCode, 'Join code')}
          >Copy</button>
        </div>
      </div>

      {#if meshStatus?.pin_missing}
        <div class="caution" style="margin-top:12px">
          <span><b>No pairing PIN yet.</b> Press <b>Generate</b> (the refresh button) to create a PIN and join code.</span>
        </div>
      {/if}

      {#if useFm4}
        <div class="form-row" style="border:0;padding-bottom:0">
          <label class="lbl" for="beacon-sync-key">Sync key<small>enter this instead of the PIN · stays in this tab only</small></label>
          <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
            <div style="position:relative;flex:1 1 0;min-width:0;display:flex;align-items:center">
              <input
                id="beacon-sync-key"
                type={showSyncKey ? 'text' : 'password'}
                class="mono"
                readonly
                value={syncKey}
                style="width:100%;padding-right:38px"
              />
              <button
                type="button"
                class="field-btn"
                aria-label={showSyncKey ? 'Hide sync key' : 'Show sync key'}
                title={showSyncKey ? 'Hide' : 'Show'}
                on:click={() => (showSyncKey = !showSyncKey)}
              >
                <Icon name={showSyncKey ? 'i-eye-off' : 'i-eye'} size={16} />
              </button>
            </div>
            <button
              class="btn icon-only"
              type="button"
              title="Generate fresh sync key, Pairing PIN &amp; Join code"
              aria-label="Generate fresh sync key, Pairing PIN and Join code"
              disabled={rotatingPin || $session.readOnly}
              on:click={rotatePinAndCode}
            >
              <Icon name="i-refresh" size={15} />
            </button>
            <button
              class="btn"
              type="button"
              style="min-width:86px;justify-content:center;flex:0 0 auto"
              on:click={() => copyText(syncKey, 'Sync key')}
            >Copy</button>
          </div>
        </div>
      {:else}
      <div class="form-row" style="border:0;padding-bottom:0">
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
      {/if}

        {#if pairMode === 'auto'}
          <p class="hint" style="margin:10px 0 0">Share the code and the sync key separately where you can: the code alone reveals nothing.</p>
        {/if}
      {/if}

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
      <h2>{isMonitoredAgent ? 'Joined to network' : 'Joined to mesh'}</h2>
      <span class="sub">{isMonitoredAgent ? 'Monitored AP' : 'Adopted AP'}</span>
    </div>
    <div class="panel-b">
      <MeshMembershipBanner onLeft={() => { void load(true); }} />
      {#if isMonitoredAgent}
        <p style="margin:0 0 6px"><b>This router is already part of a network.</b></p>
        <p class="hint" style="margin:0">
          The Gateway monitors this router; it keeps its own Wi-Fi and settings. To leave the network, press Leave next to the Gateway below.
        </p>
      {:else}
        <p style="margin:0 0 6px"><b>This router is already part of a mesh network.</b></p>
        <p class="hint" style="margin:0 0 14px">
          Manage roaming settings, inspect mesh routers, or leave this mesh from Mesh Wi-Fi.
        </p>
        <button class="btn primary" type="button" on:click={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
      {/if}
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
        <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
          <input
            id="beacon-join-input"
            bind:this={joinInputEl}
            type="text"
            class="mono"
            bind:value={joinCodeInput}
            placeholder="Paste join code (FM3 / FM4P)"
            disabled={joining || promoting || previewingJoin || $session.readOnly}
            on:paste={(e) => onPasteEvent('code', e)}
            style="flex:1 1 0;min-width:0"
          />
          <button
            class="btn icon-only"
            type="button"
            title="Paste Join code (replaces current value)"
            aria-label="Paste Join code"
            disabled={joining || promoting || previewingJoin || $session.readOnly}
            on:click={() => void pasteFromClipboard('code')}
          >
            <Icon name="i-paste" size={15} />
          </button>
        </div>
      </div>

      <div class="form-row" style="border:0;padding-bottom:8px">
        <label class="lbl" for="beacon-join-pin">{secretUi.label}<small>shown on the Gateway</small></label>
        <div class="ctl" style="flex-wrap:nowrap;gap:8px;width:100%">
          <div style="position:relative;flex:1 1 0;min-width:0;max-width:260px;display:flex;align-items:center">
            <input
              id="beacon-join-pin"
              bind:this={joinPinEl}
              type={showJoinPin ? 'text' : 'password'}
              inputmode={secretUi.inputmode}
              maxlength={secretUi.maxlength}
              autocapitalize="characters"
              spellcheck="false"
              class="mono"
              bind:value={joinPinInput}
              placeholder={secretUi.placeholder}
              disabled={joining || promoting || previewingJoin || $session.readOnly}
              on:paste={(e) => onPasteEvent('pin', e)}
              style="width:100%;padding-right:38px"
            />
            <button
              type="button"
              class="field-btn"
              aria-label={`${showJoinPin ? 'Hide' : 'Show'} ${secretUi.noun}`}
              title={showJoinPin ? 'Hide' : 'Show'}
              on:click={() => (showJoinPin = !showJoinPin)}
            >
              <Icon name={showJoinPin ? 'i-eye-off' : 'i-eye'} size={16} />
            </button>
          </div>
          <button
            class="btn icon-only"
            type="button"
            title={`Paste ${secretUi.noun} (replaces current value)`}
            aria-label={`Paste ${secretUi.noun}`}
            disabled={joining || promoting || previewingJoin || $session.readOnly}
            on:click={() => void pasteFromClipboard('pin')}
          >
            <Icon name="i-paste" size={15} />
          </button>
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
      <h2>Beacons in network <span class="cnt-pill">{visibleRouters.length}</span></h2>
      <div style="margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        {#if meshStatus?.role !== 'standalone'}
          <AutoRefreshBadge
            intervalMs={BEACONS_POLL_MS}
            active={true}
            refreshing={refreshingNodes || autoPollingNodes}
            updatedAt={lastBeaconsUpdatedAt}
          />
        {/if}
        {#if !isAgent && $pendingUpdateSummary.beaconCount > 0 && !$session.readOnly}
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
        ><span class="spin-ic" class:spinning={refreshingNodes}><Icon name="i-refresh" size={14} /></span> Refresh</button>
      </div>
    </div>
    {#if !visibleRouters.length}
      <div class="panel-b">
        <p class="hint" style="margin:0">No beacons in network discovered yet.</p>
      </div>
    {:else}
      <div class="tbl-desktop" style="overflow-x:auto">
        <table class="clients">
          <thead>
            <tr><th>Router</th><th>Mode</th><th>Status</th><th>Link</th><th style="text-align:right">Actions</th></tr>
          </thead>
          <tbody>
            {#each visibleRouters as node}
              <tr>
                <td>
                  <div class="cname">
                    <span class="mi"><Icon name="d-router" size={17} /></span>
                    <span><b>{node.name || node.ip || 'Router'}</b><small class="mono">{node.ip || '—'}</small></span>
                  </div>
                </td>
                <td>
                  <span class={nodeBadge(nodeKindOf(node.role, node.mode))}>{routerModeLabel(node)}</span>
                </td>
                <td>
                  <div class="node-status">
                    {#each statusesByIp.get(node.ip || node.name || '') ?? [] as st}<span class="statechip {st.cls}" title={st.title}>{st.label}</span>{/each}
                  </div>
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
                    {#if !isAgent && isOutOfSync(node) && !$session.readOnly && node.ip}
                      <button
                        class="btn sm primary"
                        type="button"
                        style="min-width:auto;height:30px;padding:0 11px"
                        disabled={syncingIp === node.ip || node.online === false}
                        on:click={() => void syncRowNow(node)}
                      >{syncingIp === node.ip ? 'Syncing…' : 'Sync now'}</button>
                    {/if}
                    {#if !isAgent}
                      <button
                        class="btn sm"
                        type="button"
                        style="min-width:auto;height:30px;padding:0 11px"
                        disabled={$session.readOnly}
                        on:click={() => openManage(node)}
                      >Manage</button>
                    {/if}
                    <button
                      class="btn sm danger"
                      type="button"
                      style="min-width:auto;height:30px;padding:0 11px"
                      disabled={$session.readOnly}
                      on:click={() => openRemoveModal(node)}
                    >{isAgent ? 'Leave' : 'Remove'}</button>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <div class="mcard-list">
        {#each visibleRouters as node}
          <div class="mcard">
            <div class="mcard-h">
              <div class="cname" style="min-width:0">
                <span class="mi"><Icon name="d-router" size={17} /></span>
                <span><b>{node.name || node.ip || 'Router'}</b><small class="mono">{node.ip || '—'}</small></span>
              </div>
              <span class={nodeBadge(nodeKindOf(node.role, node.mode))}>{routerModeLabel(node)}</span>
            </div>
            <div class="mcard-meta">
              <span>Link: {node.signal != null && node.signal !== '' ? `Wireless (${node.signal} dBm)` : (node.backhaul === 'wireless' ? 'Wireless' : 'Wired')}</span>
              {#each statusesByIp.get(node.ip || node.name || '') ?? [] as st}<span class="statechip {st.cls}" title={st.title}>{st.label}</span>{/each}
            </div>
            <div class="mcard-actions">
              {#if !isAgent && isOutOfSync(node) && !$session.readOnly && node.ip}
                <button class="btn sm primary" type="button" disabled={syncingIp === node.ip || node.online === false} on:click={() => void syncRowNow(node)}>
                  {syncingIp === node.ip ? 'Syncing…' : 'Sync now'}
                </button>
              {/if}
              {#if !isAgent}
                <button
                  class="btn sm"
                  type="button"
                  disabled={$session.readOnly}
                  on:click={() => openManage(node)}
                >Manage</button>
              {/if}
              <button
                class="btn sm danger"
                type="button"
                disabled={$session.readOnly}
                on:click={() => openRemoveModal(node)}
              >{isAgent ? 'Leave' : 'Remove'}</button>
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
    <label style="display:flex;align-items:flex-start;gap:9px;font-size:13px;color:var(--ink-dim);cursor:pointer;margin-bottom:10px">
      <input type="checkbox" bind:checked={monitorSyncTimeAndCountry} style="margin-top:2px" />
      <span>
        <b>For Monitored AP:</b> Auto-sync clock (Gateway NTP) &amp; Wi-Fi country (<span class="mono">{joinPreview?.country || 'Driver default'}</span>) with the Gateway
      </span>
    </label>
    <div style="border-top:1px solid var(--line);padding-top:10px">
      <label style="display:flex;align-items:flex-start;gap:9px;font-size:13px;color:var(--ink-dim);cursor:pointer">
        <input type="checkbox" bind:checked={syncGatewayPassword} style="margin-top:2px" />
        <span>
          <b>Sync router login password with Gateway</b>
          <span style="display:block;font-size:12px;color:var(--muted)">Uses the same root password so the Gateway signs in automatically from Beacons.</span>
        </span>
      </label>
      {#if syncGatewayPassword}
        <div style="margin-top:8px;padding-left:24px">
          <PasswordInput
            id="beacon-join-sync-pw"
            bind:value={gatewaySyncPasswordInput}
            placeholder="Gateway password (leave blank to keep current)"
            disabled={joining}
          />
        </div>
      {/if}
    </div>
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
          <label class="lbl" for="beacon-ap-gw">Gateway address</label>
          {#if !editApGw}
            <button class="btn sm ghost" type="button" on:click={() => (editApGw = true)} title="Edit Gateway address">✎ Edit</button>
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
        <span class="ro-sub">Wi-Fi ({(joinPreview?.ssid_names || []).join(', ') || 'Main SSID'}), country ({joinPreview?.country || 'Driver default'}), 802.11r, usteer, Gateway NTP &amp; timezone</span>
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
    { what: 'Wired Access Point conversion', luci: 'Network → Interfaces & Network → DHCP', config: '/etc/config/network / dhcp' },
    { what: 'Mesh Wi-Fi & AP Operation Mode', luci: 'Network → Wireless / Interfaces', config: '/etc/config/wireless · /etc/config/system' }
  ]}
/>
{/if}

<style>
  .node-status { display: flex; flex-wrap: wrap; gap: 6px; }
  .pair-modes { border: 0; margin: 0 0 6px; padding: 0; display: grid; gap: 8px; }
  .pair-modes legend { margin-bottom: 8px; padding: 0; }
  .pair-mode { display: flex; gap: 10px; align-items: flex-start; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; cursor: pointer; background: var(--panel); }
  .pair-mode.sel { border-color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); background: var(--accent-soft); }
  .pair-mode input { margin-top: 3px; }
  .pair-mode small { display: block; margin-top: 3px; color: var(--muted); font-size: 12.5px; line-height: 1.45; }
  .reauth { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .reauth :global(.pw-outer) { flex: 1 1 220px; min-width: 0; }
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
  title={removeTarget ? (isAgent ? LEAVE_NETWORK.title : `Remove ${removeTarget.name || removeTarget.ip}?`) : 'Remove beacon?'}
  busy={removingBeacon}
  danger={true}
  confirmLabel={removingBeacon ? (isAgent ? LEAVE_NETWORK.busyLabel : 'Removing…') : isAgent ? LEAVE_NETWORK.confirmLabel : 'Remove Beacon'}
  onConfirm={confirmRemoveBeacon}
  onCancel={() => { if (!removingBeacon) removeTarget = null; }}
>
  {#if removeTarget}
    <p class="hint" style="margin:0 0 12px">
      {#if isMonitoredAgent}
        {LEAVE_NETWORK.monitored(removeTarget.ip || '192.168.1.1')}
      {:else if isAgent}
        {LEAVE_NETWORK.adopted(removeTarget.ip || '192.168.1.1')}
      {:else if removeTarget.mode === 'monitor'}
        Clears mesh monitoring membership for <b class="mono">{removeTarget.ip}</b> while keeping its standalone router/Wi-Fi settings untouched.
      {:else}
        Removes <b class="mono">{removeTarget.ip}</b> from Beacons and the Wi-Fi mesh while keeping its current Wi-Fi SSIDs, passwords, and Wired AP mode. If unreachable, Gateway drops its stale entry immediately.
      {/if}
    </p>
    {#if isAgent}
      <p class="hint" style="margin:0 0 12px">{LEAVE_NETWORK.limitsNote}</p>
    {:else if removeLimits.state === 'loading'}
      <p class="hint" style="margin:0 0 12px">Checking for internet limits on this router…</p>
    {:else if removeLimits.state === 'unknown'}
      <p class="hint" style="margin:0 0 12px">Any internet limits on this router (parental pause, schedules, blocks) stay active. Sign in to it first to see or remove them.</p>
    {:else if removeLimits.state === 'ok' && removeLimitCount}
      <p class="hint" style="margin:0 0 8px">
        This router keeps internet limits for <b>{removeLimitCount} device{removeLimitCount === 1 ? '' : 's'}</b> (parental pause, schedules, blocks or bandwidth).
        They stay active after removal and can still be changed in Flux on that router.
      </p>
      <label class="followlbl" style="display:flex;align-items:flex-start;gap:8px;font-size:13.5px;margin-bottom:12px">
        <input type="checkbox" bind:checked={removeAlsoLimits} style="margin-top:3px" />
        <span>Also delete these limits (those devices get unrestricted internet again)</span>
      </label>
    {/if}
    {#if (isAgent ? meshStatus?.mode !== 'monitor' : removeTarget.mode !== 'monitor')}
      <label class="followlbl" style="display:flex;align-items:flex-start;gap:8px;font-size:13.5px">
        <input type="checkbox" bind:checked={removeRestoreSnapshot} style="margin-top:3px" />
        <span>{LEAVE_NETWORK.restoreLabel}</span>
      </label>
      {#if isAgent}<p class="hint" style="margin:6px 0 0">{LEAVE_NETWORK.restoreHint}</p>{/if}
    {/if}
  {/if}
</Modal>
