// Multi-AP Wi-Fi profile replication & safe beacon removal helpers.
// Syncs Gateway Main LAN Wi-Fi SSIDs + country + profile_rev sequentially (leaf-first)
// to signed-in Adopted APs via flux.ap, flagging offline/unsigned Adopted APs as Out of sync (Option B).
import { tr } from './i18n';
import { LEAVE_NETWORK } from './leaveNetwork';
import { DEFAULT_NETMASK, TIMEOUT_MS } from './defaults';
import { get, writable } from 'svelte/store';
import { autoAuthenticateBeacons, forgetBeaconTrust, getBeaconAuthState, getBeaconClient, signOutBeacon } from './beaconSession';
import { checkBeaconIpConflict, computeProfileRev, inferMeshRadioBand, steeringFromUsteer, type JoinV3Ssid, type MeshSteering } from './meshCrypto';
import { call, defaultUbusClient, UbusError, type UbusClient } from './ubus';
import { radioIdsOf, waitForRadiosHealthy } from './wireless';

const UBUS_NOT_FOUND = 4;
import { wirelessStatus } from './net';
import { pollUntil } from './poll';
import { t } from './i18n';
import { MeshActionReply, MeshNodes, MeshStatus, callChecked, getUciConfig, noUci, optStr, type WirelessRadio } from './schemas';
import { errorText } from './errors';
import { mirrorSchedulesToAp, removeMirroredSchedules } from './wifiScheduleMesh';
import { loadWifiSchedules } from './wifiSchedule';

export interface GatewayWifiProfile {
  meshId: string;
  role: string;
  country: string;
  profileRev: string;
  ssids: JoinV3Ssid[];
  /** The Gateway's roaming/steering (usteer), synced to Adopted APs (HIL HW-5); absent without usteer. */
  steering?: MeshSteering;
  /**
   * U-MESH-EMPTY: the Wi-Fi config was read, the Gateway has radios, and it broadcasts no main network
   * (the user deleted or turned off the last one). Adopted APs then mirror that: sent as `no_networks`.
   * Never set for an unreadable config (that throws, C-52) or a router without radios.
   */
  noNetworks?: boolean;
}

export interface MeshSyncState {
  gatewayProfileRev: string;
  outOfSyncIps: string[];
  outOfSyncNames: Record<string, string>;
  lastErrorByIp: Record<string, string>;
  lastSyncedAt: number;
  syncing: boolean;
}

export const meshSyncState = writable<MeshSyncState>({
  gatewayProfileRev: '',
  outOfSyncIps: [],
  outOfSyncNames: {},
  lastErrorByIp: {},
  lastSyncedAt: 0,
  syncing: false
});

export interface MeshNodeLite {
  ip?: string | undefined;
  name?: string | undefined;
  role?: string | undefined;
  mode?: string | undefined;
  backhaul?: string | undefined;
  signal?: string | number | undefined;
  profile_rev?: string | undefined;
  self?: boolean | undefined;
}

export interface ManagedBeacon {
  ip: string;
  name?: string;
  role?: string;
  mode?: string;
  backhaul?: string;
  signal?: string | number;
  profile_rev?: string;
}

const truthy = (v: unknown) => v === '1' || v === 1 || v === true;
const isNetworkLan = (net: unknown): boolean => {
  if (Array.isArray(net)) return net.map(String).includes('lan');
  if (typeof net === 'string') return net.split(/\s+/).includes('lan');
  return false;
};

export function markBeaconOutOfSync(ip: string, name?: string, err?: string) {
  const cleanIp = ip.trim();
  if (!cleanIp) return;
  meshSyncState.update((st) => ({
    ...st,
    outOfSyncIps: st.outOfSyncIps.includes(cleanIp) ? st.outOfSyncIps : [...st.outOfSyncIps, cleanIp],
    outOfSyncNames: name ? { ...st.outOfSyncNames, [cleanIp]: name } : st.outOfSyncNames,
    lastErrorByIp: err ? { ...st.lastErrorByIp, [cleanIp]: err } : st.lastErrorByIp
  }));
}

export function clearBeaconOutOfSync(ip: string) {
  const cleanIp = ip.trim();
  meshSyncState.update((st) => {
    const nextNames = { ...st.outOfSyncNames };
    const nextErrs = { ...st.lastErrorByIp };
    delete nextNames[cleanIp];
    delete nextErrs[cleanIp];
    return {
      ...st,
      outOfSyncIps: st.outOfSyncIps.filter((x) => x !== cleanIp),
      outOfSyncNames: nextNames,
      lastErrorByIp: nextErrs
    };
  });
}

export function reconcileOutOfSyncNodes(nodes: MeshNodeLite[], gatewayProfileRev: string) {
  const outIps: string[] = [];
  const names: Record<string, string> = {};
  const existing = get(meshSyncState);
  for (const n of nodes) {
    const ip = String(n.ip || '').trim();
    if (!ip || n.self || n.role === 'controller' || n.mode === 'monitor') continue;
    const revMismatch = Boolean(gatewayProfileRev && n.profile_rev && n.profile_rev !== gatewayProfileRev);
    const prevMarked = existing.outOfSyncIps.includes(ip) && !n.profile_rev;
    if (revMismatch || prevMarked) {
      outIps.push(ip);
      if (n.name) names[ip] = n.name;
    }
  }
  meshSyncState.update((st) => ({
    ...st,
    gatewayProfileRev: gatewayProfileRev || st.gatewayProfileRev,
    outOfSyncIps: outIps,
    outOfSyncNames: { ...st.outOfSyncNames, ...names }
  }));
}

/** Read Gateway active Main LAN Wi-Fi SSIDs + country + profile_rev directly from UCI/flux.mesh. */
export async function readGatewayMainWifiProfile(client: UbusClient = defaultUbusClient): Promise<GatewayWifiProfile> {
  const [stRes, wRes, wstRes, uRes] = await Promise.all([
    callChecked(MeshStatus, 'flux.mesh', 'status', {}, {}, client).catch(() => null),
    // Only "no wireless config" (NOT_FOUND: a router without Wi-Fi) means an empty profile. Any other
    // failure, a garbled reply included, throws (C-52): an empty profile would make every beacon
    // delete its LAN Wi-Fi.
    getUciConfig('wireless', client).catch((e: unknown) => {
      if (e instanceof UbusError && e.code === UBUS_NOT_FOUND) return noUci();
      throw e;
    }),
    wirelessStatus(client).catch(() => ({}) as Record<string, WirelessRadio>),
    // No usteer (not installed / unreadable): the profile carries no steering and APs keep theirs.
    getUciConfig('usteer', client).catch(() => null)
  ]);
  const usteerSec = Object.values(uRes ?? {}).find((s) => s['.type'] === 'usteer');
  const steering = usteerSec ? steeringFromUsteer(usteerSec) : undefined;
  const wVals = wRes;
  const wst = wstRes;
  let country = '';
  const devBand: Record<string, string> = {};
  const disabledDevs = new Set<string>();
  const ssids: JoinV3Ssid[] = [];

  for (const [id, s] of Object.entries(wVals)) {
    if (s['.type'] !== 'wifi-device') continue;
    if (!country && typeof s.country === 'string' && s.country.trim()) {
      country = s.country.trim().toUpperCase();
    }
    if (truthy(s.disabled)) disabledDevs.add(id);
    const band = inferMeshRadioBand(s, wst[id]?.config);
    if (band) devBand[id] = band;
  }

  // Only SSIDs the Gateway actually broadcasts: pushing disabled ones would make beacons broadcast
  // networks the Gateway turned off (C-54). With none, sync refuses rather than wiping beacons (C-52).
  const collect = (): JoinV3Ssid[] => {
    const out: JoinV3Ssid[] = [];
    const seen = new Set<string>();
    for (const s of Object.values(wVals)) {
      if (s['.type'] !== 'wifi-iface') continue;
      if ((optStr(s.mode) || 'ap') !== 'ap' || !isNetworkLan(s.network)) continue;
      const devId = optStr(s.device);
      if (truthy(s.disabled) || disabledDevs.has(devId)) continue;
      const ssid = optStr(s.ssid).trim();
      if (!ssid) continue;
      const enc = optStr(s.encryption) || 'none';
      const key = enc === 'none' || enc === 'owe' ? '' : optStr(s.key);
      const band = devBand[devId] || '';
      const sig = `${band}|${ssid}|${enc}|${key}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push({
        ssid,
        enc,
        key,
        band,
        hidden: truthy(s.hidden),
        isolate: truthy(s.isolate),
        roaming: truthy(s.ieee80211r) // unset means off in OpenWrt (C-54)
      });
    }
    return out;
  };

  ssids.push(...collect());
  const hasRadios = Object.values(wVals).some((s) => s['.type'] === 'wifi-device');

  const countryFinal = country;
  const profileRev = String(stRes?.profile_rev || '').trim() || computeProfileRev(countryFinal, ssids, steering);
  return {
    meshId: String(stRes?.mesh_id || 'flux'),
    role: String(stRes?.role || 'standalone'),
    country: countryFinal,
    profileRev,
    ssids,
    ...(steering ? { steering } : {}),
    ...(!ssids.length && hasRadios ? { noNetworks: true } : {})
  };
}

export interface SyncBeaconOutcome {
  ok: boolean;
  ip: string;
  profileRev?: string;
  error?: string;
  /** Wi-Fi synced, but the Gateway's Wi-Fi schedules could not be copied (U-SCHED-AP). */
  scheduleError?: string;
}

/** Push Gateway Main LAN Wi-Fi profile to a single signed-in Adopted AP via flux.ap. */
export async function syncSingleAdoptedBeacon(
  ip: string,
  profile?: GatewayWifiProfile
): Promise<SyncBeaconOutcome> {
  const targetIp = ip.trim();
  if (!targetIp) return { ok: false, ip: targetIp, error: 'Missing beacon IP' };
  const auth = getBeaconAuthState(targetIp);
  if (!auth.authenticated) {
    const err = 'Sign in to this beacon first to sync Wi-Fi settings.';
    markBeaconOutOfSync(targetIp, undefined, err);
    return { ok: false, ip: targetIp, error: err };
  }
  let gw: GatewayWifiProfile;
  try {
    gw = profile ?? (await readGatewayMainWifiProfile());
  } catch {
    const err = t('mesh.syncProfileUnreadable');
    markBeaconOutOfSync(targetIp, undefined, err);
    return { ok: false, ip: targetIp, error: err };
  }
  if (!gw.ssids.length && !gw.noNetworks) {
    const err = t('mesh.syncProfileEmpty');
    markBeaconOutOfSync(targetIp, undefined, err);
    return { ok: false, ip: targetIp, error: err };
  }
  try {
    const client = getBeaconClient(targetIp);
    const res = await callChecked(
      MeshActionReply,
      'flux.mesh',
      'sync_wifi',
      {
        payload: {
          mesh_id: gw.meshId,
          country: gw.country,
          profile_rev: gw.profileRev,
          ssids: gw.ssids,
          ...(gw.steering ? { steering: gw.steering } : {}),
          ...(gw.noNetworks ? { no_networks: true } : {})
        }
      },
      { retries: 0, timeoutMs: TIMEOUT_MS.meshAction },
      client
    );
    if (res.ok !== true) {
      const msg = res.message || t('mesh.syncNotConfirmed');
      markBeaconOutOfSync(targetIp, undefined, msg);
      return { ok: false, ip: targetIp, error: msg };
    }
    // Success only once the beacon reports the new revision, which it stores after applying (C-53).
    const st = await callChecked(MeshStatus, 'flux.mesh', 'status', {}, { retries: 0, timeoutMs: TIMEOUT_MS.meshStatusConfirm }, client);
    if ((st.profile_rev || '') !== gw.profileRev) {
      const msg = t('mesh.syncNotConfirmed');
      markBeaconOutOfSync(targetIp, undefined, msg);
      return { ok: false, ip: targetIp, error: msg };
    }
    clearBeaconOutOfSync(targetIp);
    // Same Wi-Fi, same quiet hours: copy the Gateway's schedules too. Reported, never fatal to the
    // Wi-Fi sync (the Wi-Fi Schedule tab shows the AP as not up to date and can retry).
    const scheduleError = await loadWifiSchedules()
      .then((list) => mirrorSchedulesToAp(list, client))
      .then(() => '')
      .catch((e: unknown) => errorText(e, tr('wifisched.apFailed', 'Could not update this access point.')));
    return { ok: true, ip: targetIp, profileRev: gw.profileRev, ...(scheduleError ? { scheduleError } : {}) };
  } catch (e) {
    const msg = errorText(e, tr('meshSync.couldNotReachBeacon', 'Could not reach beacon'));
    markBeaconOutOfSync(targetIp, undefined, msg);
    return { ok: false, ip: targetIp, error: msg };
  }
}

/**
 * After a mesh change that reloads this router's own Wi-Fi (e.g. "Make this the Gateway" turns on
 * 802.11r on every SSID), confirm its radios broadcast (HIL HW-I2). Empty when healthy.
 */
export async function checkLocalRadios(client: UbusClient = defaultUbusClient): Promise<string[]> {
  const ids = await radioIdsOf(client);
  return ids.length ? waitForRadiosHealthy(ids, client) : [];
}

/** After a sync, confirm the Beacon's radios actually broadcast (sync_wifi reloads its Wi-Fi). */
export async function checkBeaconRadios(ip: string): Promise<string[]> {
  const client = getBeaconClient(ip.trim());
  const ids = await radioIdsOf(client);
  return ids.length ? waitForRadiosHealthy(ids, client) : [];
}

export interface FleetSyncResult {
  attempted: number;
  syncedIps: string[];
  outOfSyncIps: string[];
  failed: { ip: string; name: string; error: string }[];
  profileRev: string;
}

/**
 * Push current Gateway Main LAN Wi-Fi settings to all Adopted AP beacons (leaf-first).
 * Option B: Signed-in reachable Adopted APs sync immediately; offline/unsigned Adopted APs
 * are cleanly recorded in `meshSyncState` as `Out of sync · Sync now`.
 */
export async function syncAdoptedBeacons(opts?: {
  nodes?: MeshNodeLite[];
  profile?: GatewayWifiProfile;
}): Promise<FleetSyncResult> {
  meshSyncState.update((st) => ({ ...st, syncing: true }));
  try {
    const gw = opts?.profile ?? (await readGatewayMainWifiProfile());
    let nodes = opts?.nodes;
    if (!nodes) {
      const res = await callChecked(MeshNodes, 'flux.mesh', 'nodes', { refresh: false }).catch(() => ({ nodes: [] }));
      nodes = res.nodes;
    }

    const adopted = (nodes || []).filter((n) => {
      const ip = String(n.ip || '').trim();
      return Boolean(ip && !n.self && n.role !== 'controller' && n.mode !== 'monitor');
    });

    if (adopted.length > 0) {
      await autoAuthenticateBeacons(adopted.map((n) => String(n.ip || '').trim()).filter(Boolean)).catch(() => {});
    }

    // Leaf-first ordering: wireless backhaul nodes sync before wired backhaul nodes.
    adopted.sort((a, b) => Number(b.backhaul === 'wireless') - Number(a.backhaul === 'wireless'));

    const syncedIps: string[] = [];
    const outOfSyncIps: string[] = [];
    const outNames: Record<string, string> = {};
    const errs: Record<string, string> = {};
    const failed: { ip: string; name: string; error: string }[] = [];

    for (const n of adopted) {
      const ip = String(n.ip || '').trim();
      const name = String(n.name || ip);
      const outcome = await syncSingleAdoptedBeacon(ip, gw);
      if (outcome.ok) {
        syncedIps.push(ip);
      } else {
        outOfSyncIps.push(ip);
        outNames[ip] = name;
        const msg = outcome.error || 'Out of sync';
        errs[ip] = msg;
        failed.push({ ip, name, error: msg });
      }
    }

    meshSyncState.set({
      gatewayProfileRev: gw.profileRev,
      outOfSyncIps,
      outOfSyncNames: outNames,
      lastErrorByIp: errs,
      lastSyncedAt: Date.now(),
      syncing: false
    });

    return { attempted: adopted.length, syncedIps, outOfSyncIps, failed, profileRev: gw.profileRev };
  } catch (e) {
    meshSyncState.update((st) => ({ ...st, syncing: false }));
    throw e;
  }
}

export interface RemoveBeaconOptions {
  ip: string;
  name?: string;
  mode?: string;
  restoreSnapshot?: boolean;
  gatewayIp?: string;
  gatewayMask?: string;
  usedIps?: string[];
  /** How long to keep asking a beacon whether it left when its reply was lost (tests pass 0). */
  verifyLeaveMs?: number;
  /** The Gateway's view of the node: false = offline, so its entry may be dropped without a leave. */
  online?: boolean;
  /**
   * Explicit "only drop it from this list" (e.g. a router you do not recognise, S-10): no sign-in,
   * no leave; the router keeps its mesh settings.
   */
  dropOnly?: boolean;
}

export interface RemoveBeaconResult {
  remoteCleared: boolean;
  snapshotRestored: boolean;
  gatewayRemoved: boolean;
  /**
   * HIL HW-6: the router is online but not signed in, so it could not be told to leave. Nothing was
   * changed on either router; sign in to it (Manage), then Remove again, or choose dropOnly.
   */
  needsSignIn?: boolean;
  message: string;
}

/** Polls a beacon until it reports it left the mesh (role standalone); false on timeout. */
export function waitForStandalone(client: UbusClient, budgetMs: number, stepMs = 3_000): Promise<boolean> {
  return pollUntil(async () => {
    const st = await callChecked(MeshStatus, 'flux.mesh', 'status', {}, { retries: 0, timeoutMs: TIMEOUT_MS.meshStatus }, client);
    return st.role === 'standalone';
  }, budgetMs, stepMs);
}

/**
 * Remove a beacon cleanly from the network:
 * 1) If signed in & reachable, tells beacon `flux.mesh leave` (+ safe snapshot restore without IP conflict).
 * 2) Always removes/blocks the node entry on the Gateway (`flux.mesh remove_node`) so offline beacons vanish immediately.
 */
export async function removeBeaconFromNetwork(opts: RemoveBeaconOptions): Promise<RemoveBeaconResult> {
  const ip = opts.ip.trim();
  if (!ip) throw new Error(tr('meshSync.beaconIpAddressIsRequired', 'Beacon IP address is required.'));
  const wantRestore = Boolean(opts.restoreSnapshot && opts.mode !== 'monitor');
  let remoteCleared = false;
  let restoreNote = '';
  let snapshotRestored = false;

  if (!getBeaconAuthState(ip).authenticated) {
    await autoAuthenticateBeacons([ip]).catch(() => {});
  }

  const label = opts.name || ip;
  if (!opts.dropOnly && opts.online !== false && !getBeaconAuthState(ip).authenticated) {
    // Dropping only the Gateway entry here would orphan a router that still runs as an Adopted AP
    // (Gateway Wi-Fi, DHCP off) and is then neither a Beacon nor "Ready to add" (HIL HW-6).
    return {
      remoteCleared: false,
      snapshotRestored: false,
      gatewayRemoved: false,
      needsSignIn: true,
      message: tr(
        'meshSync.removeNeedsSignIn',
        'Nothing was changed. Sign in to {label} first so it can leave the mesh, then press Remove again.',
        { label }
      )
    };
  }

  if (!opts.dropOnly && getBeaconAuthState(ip).authenticated) {
    try {
      const client = getBeaconClient(ip);
      // Leaving takes its wireless link away; without a cable nobody could reach it any more.
      const way = await client
        .call<{ cable?: boolean; link?: unknown }>('flux.backhaul', 'status', {}, { retries: 0 })
        .catch(() => null);
      if (way?.link && way.cable === false) {
        return {
          remoteCleared: false,
          snapshotRestored: false,
          gatewayRemoved: false,
          message: tr(
            'meshSync.wirelessOnly',
            'Nothing was changed. {label} is connected over Wi-Fi only: connect its network cable first, then press Remove again.',
            { label }
          )
        };
      }
      // Its copies of Gateway Wi-Fi schedules go with it (the AP's leave also drops them; this covers
      // an AP running an older flux-mesh).
      await removeMirroredSchedules(client).catch(() => 0);
      // Verify current IP conflict safety before asking the remote script to restore non-conflicting IP
      const safeHint =
        opts.gatewayIp &&
        checkBeaconIpConflict(ip, opts.gatewayIp, opts.gatewayMask || DEFAULT_NETMASK, (opts.usedIps || []).filter((x) => x !== ip)) !== 'ok';
      const r = await callChecked(
        MeshActionReply,
        'flux.mesh',
        'leave',
        { restore_snapshot: wantRestore && !safeHint ? true : wantRestore },
        { retries: 0, timeoutMs: TIMEOUT_MS.meshAction },
        client
      );
      if (r.ok !== false) {
        remoteCleared = true;
        // An older flux-mesh does not say whether it restored; then the request is all we know.
        snapshotRestored = wantRestore && r.restored !== false;
        restoreNote = typeof r?.note === 'string' ? r.note : '';
      }
    } catch {
      // A restore reloads the beacon's network and Wi-Fi inside the call, so the reply is often lost
      // even though the leave happened (hardware, 25.12.6). Ask the beacon what it is now.
      if (await waitForStandalone(getBeaconClient(ip), opts.verifyLeaveMs ?? 45_000)) {
        remoteCleared = true;
        snapshotRestored = wantRestore;
      }
      /* Otherwise the beacon may be unplugged/offline — still drop the stale Gateway entry below */
    }
  }

  let gatewayRemoved: boolean;
  try {
    const r = await call<{ ok?: boolean } | null>('flux.mesh', 'remove_node', { ip }, { retries: 0 });
    gatewayRemoved = r?.ok !== false;
  } catch {
    gatewayRemoved = false;
  }

  clearBeaconOutOfSync(ip);
  await signOutBeacon(ip).catch(() => {});
  forgetBeaconTrust(ip);

  const message = !gatewayRemoved
    ? remoteCleared
      ? `${label} left the mesh, but it could not be removed from the Gateway beacon list. Try Remove again.`
      : `Could not remove ${label}: it did not leave the mesh and the Gateway could not drop it. Check the Gateway and try again.`
    : remoteCleared
    ? snapshotRestored
      ? `Removed ${label} and restored pre-Adopt settings (keeping non-conflicting IP).${restoreNote ? ` ${restoreNote}` : ''} ${LEAVE_NETWORK.checking()}`
      : wantRestore
        ? LEAVE_NETWORK.notRestored(tr('meshSync.removedLabel', 'Removed {label} from network.', { label }), restoreNote)
        : `Removed ${label} from network.`
    : tr(
        'meshSync.droppedKeepsMeshSettings',
        'Dropped {label} from the Gateway beacon list. It did not leave the mesh, so it keeps its mesh settings: open Flux on {ip} and choose Leave Mesh to reset it.',
        { label, ip }
      );

  return { remoteCleared, snapshotRestored, gatewayRemoved, message };
}
