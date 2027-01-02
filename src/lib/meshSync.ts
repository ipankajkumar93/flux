// Multi-AP Wi-Fi profile replication & safe beacon removal helpers.
// Syncs Gateway Main LAN Wi-Fi SSIDs + country + profile_rev sequentially (leaf-first)
// to signed-in Adopted APs via flux.ap, flagging offline/unsigned Adopted APs as Out of sync (Option B).
import { tr } from './i18n';
import { LEAVE_NETWORK } from './leaveNetwork';
import { DEFAULT_NETMASK, TIMEOUT_MS } from './defaults';
import { get, writable } from 'svelte/store';
import { confirmState } from './confirm';
import { autoAuthenticateBeacons, forgetBeaconTrust, getBeaconAuthState, getBeaconClient, pairSignedIn, signOutBeacon } from './beaconSession';
import { isUnpaired, notePairing } from './meshPairing';
import { checkBeaconIpConflict, computeProfileRev, inferMeshRadioBand, steeringFromUsteer, type JoinV3Ssid, type MeshSteering, macFilterOf } from './meshCrypto';
import { call, defaultUbusClient, registerLogoutHook, UbusError, type UbusClient } from './ubus';
import { radioIdsOf, waitForRadiosHealthy } from './wireless';

const UBUS_NOT_FOUND = 4;
import { wirelessStatus } from './net';
import { pollUntil } from './poll';
import { t } from './i18n';
import { MeshActionReply, MeshNodes, MeshStatus, callChecked, getUciConfig, noUci, optStr, type WirelessRadio } from './schemas';
import { errorCode, errorText } from './errors';
import { isIpv4 } from './validate';
import { mirrorSchedulesToAp, removeMirroredSchedules } from './wifiScheduleMesh';
import { loadWifiSchedules } from './wifiSchedule';
import { sharedNets, type SharedNet } from './sharedNets';
import { eraseConfirmed, eraseResult, prepareErase, type EraseChoice } from './beaconErase';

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
  /** Guest and IoT Wi-Fi shared with the access points (netShare.ts); empty = none, and they remove theirs. */
  nets: SharedNet[];
}

export interface MeshSyncState {
  gatewayProfileRev: string;
  outOfSyncIps: string[];
  outOfSyncNames: Record<string, string>;
  /** Missed a sync while their revision equals the Gateway's (roaming keys are not part of it): only a sync clears these. */
  sameRevIps?: string[];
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

/** Access points that did not answer while a change was sent (WIFI-13); a page reload keeps the list. */
const MISSED_KEY = 'flux-missed-syncs';
function readMissed(): string[] {
  try {
    const list: unknown = JSON.parse(sessionStorage.getItem(MISSED_KEY) || '[]');
    return Array.isArray(list) ? list.filter((ip): ip is string => typeof ip === 'string' && isIpv4(ip)) : [];
  } catch {
    return [];
  }
}
export const missedSyncs = writable<string[]>(readMissed());
function setMissed(ips: string[]) {
  missedSyncs.set(ips);
  try {
    if (ips.length) sessionStorage.setItem(MISSED_KEY, JSON.stringify(ips));
    else sessionStorage.removeItem(MISSED_KEY);
  } catch { /* storage unavailable */ }
}
export const forgetMissedSync = (ip: string) => setMissed(get(missedSyncs).filter((x) => x !== ip.trim()));
const noteMissedSync = (ip: string) => setMissed([...new Set([...get(missedSyncs), ip])]);
registerLogoutHook(() => setMissed([]));

/** The join code carries the main Wi-Fi only; flux.mesh marks the revision so while Guest or IoT Wi-Fi is to come. */
const JOINED_MAIN_ONLY = '.main';
const joinedNoted = new Set<string>();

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
  forgetMissedSync(cleanIp);
  meshSyncState.update((st) => {
    const nextNames = { ...st.outOfSyncNames };
    const nextErrs = { ...st.lastErrorByIp };
    delete nextNames[cleanIp];
    delete nextErrs[cleanIp];
    return {
      ...st,
      outOfSyncIps: st.outOfSyncIps.filter((x) => x !== cleanIp),
      sameRevIps: (st.sameRevIps ?? []).filter((x) => x !== cleanIp),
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
    if (gatewayProfileRev && n.profile_rev === gatewayProfileRev + JOINED_MAIN_ONLY && !joinedNoted.has(ip)) {
      joinedNoted.add(ip);
      noteMissedSync(ip); // meshCatchUp.ts brings the rest
    }
    const revMismatch = Boolean(gatewayProfileRev && n.profile_rev && n.profile_rev !== gatewayProfileRev);
    // Equal revisions mean it was synced meanwhile (e.g. from another computer), unless they were equal when it missed.
    const prevMarked =
      existing.outOfSyncIps.includes(ip) && (!n.profile_rev || Boolean(existing.sameRevIps?.includes(ip)));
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

const noneIfAbsent = (e: unknown) => {
  if (e instanceof UbusError && e.code === UBUS_NOT_FOUND) return noUci();
  throw e;
};

/** Read Gateway active Main LAN Wi-Fi SSIDs + country + profile_rev directly from UCI/flux.mesh. */
export async function readGatewayMainWifiProfile(client: UbusClient = defaultUbusClient): Promise<GatewayWifiProfile> {
  const [stRes, wRes, wstRes, uRes, nRes] = await Promise.all([
    callChecked(MeshStatus, 'flux.mesh', 'status', {}, {}, client).catch(() => null),
    // Only "no wireless config" (NOT_FOUND: a router without Wi-Fi) means an empty profile. Any other
    // failure, a garbled reply included, throws (C-52): an empty profile would make every beacon
    // delete its LAN Wi-Fi.
    getUciConfig('wireless', client).catch(noneIfAbsent),
    wirelessStatus(client).catch(() => ({}) as Record<string, WirelessRadio>),
    // No usteer (not installed / unreadable): the profile carries no steering and APs keep theirs.
    getUciConfig('usteer', client).catch(() => null),
    // Not readable: throws, as above. "Nothing shared" would take Guest and IoT Wi-Fi off every access point.
    getUciConfig('network', client).catch(noneIfAbsent)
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
        roaming: truthy(s.ieee80211r), // unset means off in OpenWrt (C-54)
        ...(truthy(s.ieee80211r) ? { mdomain: optStr(s.mobility_domain).toLowerCase() } : {}),
        ...macFilterOf(s)
      });
    }
    return out;
  };

  ssids.push(...collect());
  const hasRadios = Object.values(wVals).some((s) => s['.type'] === 'wifi-device');

  const nets = sharedNets(nRes, wVals, devBand, disabledDevs);
  const countryFinal = country;
  const profileRev = String(stRes?.profile_rev || '').trim() || computeProfileRev(countryFinal, ssids, steering, nets);
  return {
    meshId: String(stRes?.mesh_id || 'flux'),
    role: String(stRes?.role || 'standalone'),
    country: countryFinal,
    profileRev,
    ssids,
    nets,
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

const SYNC_ROLLBACK_MSG = () =>
  tr(
    'mesh.syncRollbackPending',
    'A change is waiting to be kept or reverted on the Gateway. Finish it before syncing access points.'
  );

/** True when this tab or the Gateway's rpcd has an unconfirmed rollback window (COMBO-07). */
async function gatewayRollbackPending(client: UbusClient = defaultUbusClient): Promise<boolean> {
  if (client === defaultUbusClient && get(confirmState).active) return true;
  const st = await callChecked(MeshStatus, 'flux.mesh', 'status', {}, { retries: 0, timeoutMs: TIMEOUT_MS.meshStatusConfirm }, client).catch(() => null);
  return st?.rollback_pending === true;
}

/** Push Gateway Main LAN Wi-Fi profile to a single signed-in Adopted AP via flux.ap. */
export async function syncSingleAdoptedBeacon(
  ip: string,
  profile?: GatewayWifiProfile
): Promise<SyncBeaconOutcome> {
  const targetIp = ip.trim();
  if (!targetIp) return { ok: false, ip: targetIp, error: 'Missing beacon IP' };
  if (await gatewayRollbackPending()) {
    return { ok: false, ip: targetIp, error: SYNC_ROLLBACK_MSG() };
  }
  const auth = getBeaconAuthState(targetIp);
  if (!auth.authenticated) {
    const err = 'Sign in to this beacon first to sync Wi-Fi settings.';
    markBeaconOutOfSync(targetIp, undefined, err);
    return { ok: false, ip: targetIp, error: err };
  }
  // The Wi-Fi passwords go only to a router that proved it belongs here.
  await pairSignedIn([targetIp]);
  if (isUnpaired(targetIp)) {
    const err = tr('pairing.chip', 'Not paired');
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
          nets: gw.nets,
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
    if ((errorCode(e) === -1 || errorCode(e) === 7) && !(e as { httpsRequired?: unknown }).httpsRequired) noteMissedSync(targetIp); // no answer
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
    if (await gatewayRollbackPending()) {
      throw new Error(SYNC_ROLLBACK_MSG());
    }
    const gw = opts?.profile ?? (await readGatewayMainWifiProfile());
    let nodes = opts?.nodes;
    if (!nodes) {
      const res = await callChecked(MeshNodes, 'flux.mesh', 'nodes', { refresh: false }).catch(() => ({ nodes: [] }));
      nodes = res.nodes;
      notePairing(res.nodes);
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
    const sameRevIps: string[] = [];
    const failed: { ip: string; name: string; error: string }[] = [];

    for (const n of adopted) {
      const ip = String(n.ip || '').trim();
      const name = String(n.name || ip);
      const outcome = await syncSingleAdoptedBeacon(ip, gw);
      if (outcome.ok) {
        syncedIps.push(ip);
      } else {
        outOfSyncIps.push(ip);
        if (n.profile_rev && n.profile_rev === gw.profileRev) sameRevIps.push(ip);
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
      sameRevIps,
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
  /** Delete this network's Wi-Fi password and every saved copy from the router, and give it this admin password. */
  erase?: EraseChoice;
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
  /** Only with `erase`: true = checked and gone, false = something is left, null = it did not answer. */
  erased?: boolean | null;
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
  let erased: boolean | null = null;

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

  const erase = opts.dropOnly ? null : (opts.erase ?? null);
  const monitored = opts.mode === 'monitor';
  if (!opts.dropOnly && getBeaconAuthState(ip).authenticated) {
    let keys: string[] = [];
    let said: boolean | undefined;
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
      if (erase) {
        const nothing = { remoteCleared: false, snapshotRestored: false, gatewayRemoved: false };
        try {
          const prep = await prepareErase(client, label, { password: erase.password, monitored });
          if (prep.stop) return { ...nothing, message: prep.stop };
          keys = prep.keys;
        } catch (e) {
          return { ...nothing, message: tr('meshSync.eraseNotStarted', '{label} was not removed. {why}', { label, why: errorText(e, '') }) };
        }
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
        { restore_snapshot: wantRestore && !safeHint ? true : wantRestore, ...(erase ? { erase: true } : {}) },
        { retries: 0, timeoutMs: TIMEOUT_MS.meshAction },
        client
      );
      if (r.ok !== false) {
        remoteCleared = true;
        // An older flux-mesh does not say whether it restored; then the request is all we know.
        snapshotRestored = wantRestore && r.restored !== false;
        restoreNote = typeof r?.note === 'string' ? r.note : '';
        said = r.erased;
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
    if (erase && !remoteCleared) {
      // Dropping it now would leave a router with the passwords that nobody looks after any more.
      return {
        remoteCleared: false,
        snapshotRestored: false,
        gatewayRemoved: false,
        message: tr('meshSync.eraseNoLeave', '{label} did not leave the network, so nothing was erased and it stays in the list.{pw} Try Remove again.', {
          label,
          pw: erase.password ? ` ${tr('beaconErase.passwordChanged', 'Its admin password is the new one.')}` : ''
        })
      };
    }
    if (erase) erased = await eraseConfirmed(getBeaconClient(ip), keys, said, monitored);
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

  if (!erase || !remoteCleared) return { remoteCleared, snapshotRestored, gatewayRemoved, message };
  return { remoteCleared, snapshotRestored, gatewayRemoved, erased, message: `${message} ${eraseResult(erased, Boolean(erase.password))}` };
}
