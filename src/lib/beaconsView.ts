// Beacons screen: reply shapes and pure helpers shared by screens/Beacons.svelte and components/beacons/*.
import { AP_SUGGESTED_IP, OPENWRT_LAN_IP } from './defaults';
import type { ManagedBeacon } from './meshSync';
import type { ApState } from './apMode';
import { generateSyncKey } from './meshCrypto';

/** flux.mesh status reply (fields the Beacons screen reads). */
export interface MeshStatus {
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

/** flux.mesh info reply. */
export interface MeshInfo {
  monitor_join?: boolean;
  pin_crypto?: boolean;
  snapshot_available?: boolean;
  engine?: string;
  usteer?: boolean;
  dawn?: boolean;
}

/** One router from flux.mesh nodes. */
export interface MeshNode {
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

/** flux.mesh preview_join reply. */
export interface JoinPreview {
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

/** How often the Beacons list re-scans in the background. */
export const BEACONS_POLL_MS = 30_000;

/** A fresh sync key for FM4P join codes, or '' if this browser cannot make one (no crypto RNG). */
export function newSyncKey(): string {
  try {
    return generateSyncKey();
  } catch {
    return '';
  }
}

/** A Beacons list status chip. */
export interface NodeStatus {
  label: string;
  cls: string;
  title: string;
}

/** Address for a new satellite: the given address, but never the Gateway's `.1`. */
export function suggestSatIp(ip?: string): string {
  const p = String(ip || '').split('.');
  if (p.length === 4) {
    if (p[3] !== '1') return p.join('.');
    p[3] = '2';
    return p.join('.');
  }
  return AP_SUGGESTED_IP;
}

/** The `.1` address of the given address's /24, as a Gateway guess. */
export function suggestGw(ip: string): string {
  const p = String(ip || '').split('.');
  if (p.length === 4) {
    p[3] = '1';
    return p.join('.');
  }
  return OPENWRT_LAN_IP;
}

export function routerModeLabel(n: MeshNode): string {
  if (n.mode === 'monitor') return 'Monitored AP';
  if (n.role === 'controller') return 'Gateway';
  return 'Adopted AP';
}

/** Why a satellite address cannot be used (checkBeaconIpConflict kinds); '' when it can. */
export function conflictText(kind: string): string {
  if (kind === 'outside_subnet') return 'Different network — the Gateway cannot reach this IP directly.';
  if (kind === 'gateway') return 'Matches the Gateway address — will cause an immediate network conflict.';
  if (kind === 'peer') return 'Already used by another beacon on this network.';
  return '';
}

/** An Adopted AP whose synced revision differs, or that a sync marked out of sync. */
export function outOfSync(n: MeshNode, gwRev: string, outIps: string[]): boolean {
  if (n.mode === 'monitor' || n.role === 'controller') return false;
  return Boolean(gwRev && n.profile_rev && n.profile_rev !== gwRev) || Boolean(n.ip && outIps.includes(n.ip));
}

export interface NodeStatusCtx {
  /** This router is an Adopted/Monitored AP (it sees only its Gateway). */
  isAgent: boolean;
  /** Signed-in state per beacon ip. */
  auth: Record<string, { authenticated?: boolean } | undefined>;
  /** Ip of the beacon being synced, or ''. */
  syncing: string;
  updates: Map<string, { hasUpdate?: boolean; availableVersion: string }>;
  gwRev: string;
  outIps: string[];
}

/** Every state of a router except its Mode, in one place (table and phone cards both use it). */
export function nodeStatuses(n: MeshNode, ctx: NodeStatusCtx): NodeStatus[] {
  const out: NodeStatus[] = [];
  if (n.online === false) out.push({ label: 'Offline', cls: 'st-paused', title: 'Not answering on the network.' });
  else out.push({ label: 'Online', cls: 'st-ok', title: 'Answering on the network.' });
  if (ctx.isAgent || n.role === 'controller' || !n.ip) return out;
  if (ctx.syncing === n.ip)
    out.push({ label: 'Syncing…', cls: 'st-sched', title: 'Sending the Gateway Wi-Fi to this router.' });
  else if (n.mode !== 'monitor') {
    out.push(
      outOfSync(n, ctx.gwRev, ctx.outIps)
        ? { label: 'Out of sync', cls: 'st-paused', title: 'Its Wi-Fi differs from the Gateway. Use Sync now.' }
        : { label: 'In sync', cls: 'st-ok', title: 'Same Wi-Fi as the Gateway.' }
    );
  }
  if (n.online !== false && !ctx.auth[n.ip]?.authenticated) {
    out.push({
      label: 'Not signed in',
      cls: 'st-sched',
      title: 'Open Manage to sign in; needed to sync and to show its devices.'
    });
  }
  const upd = ctx.updates.get(n.ip);
  if (upd?.hasUpdate)
    out.push({
      label: `Update ${upd.availableVersion.replace(/-r?\d+$/, '')}`,
      cls: 'st-sched',
      title: 'A newer Flux is available for this router.'
    });
  return out;
}

/** Order-independent fingerprint of the fields the list shows; a change means the fleet changed. */
export function nodesSignature(nodes: MeshNode[]): string {
  return nodes
    .map(
      (n) =>
        `${n.ip || ''}|${n.name || ''}|${n.role || ''}|${n.mode || ''}|${n.backhaul || ''}|${n.signal ?? ''}|${n.online !== false}|${n.profile_rev || ''}`
    )
    .sort()
    .join(';');
}

/** The Manage page's beacon from a list row (only fields that are set, for exactOptionalPropertyTypes). */
export function managedFromNode(n: MeshNode, ip: string): ManagedBeacon {
  return {
    ip,
    ...(n.name !== undefined ? { name: n.name } : {}),
    ...(n.role !== undefined ? { role: n.role } : {}),
    ...(n.mode !== undefined ? { mode: n.mode } : {}),
    ...(n.backhaul !== undefined ? { backhaul: n.backhaul } : {}),
    ...(n.signal !== undefined ? { signal: n.signal } : {}),
    ...(n.profile_rev !== undefined ? { profile_rev: n.profile_rev } : {})
  };
}

/** What to show for the join secret field: FM4P codes need the Sync key, FM3 codes the Pairing PIN. */
export const SECRET_UI = {
  sync_key: {
    label: 'Sync key',
    noun: 'sync key',
    placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX',
    inputmode: 'text',
    maxlength: 29
  },
  pin: {
    label: '8-digit Pairing PIN',
    noun: 'Pairing PIN',
    placeholder: '8-digit PIN',
    inputmode: 'numeric',
    maxlength: 8
  },
  unknown: {
    label: 'Sync key or Pairing PIN',
    noun: 'sync key or PIN',
    placeholder: 'Paste the Join code first',
    inputmode: 'text',
    maxlength: 29
  }
} as const;

/**
 * A pasted value cleaned for its field: a Join code loses all whitespace; a sync key is upper-cased
 * without whitespace (max 29); a PIN keeps its digits (max 8), or the first 8 characters if it has none.
 */
export function cleanPastedSecret(which: 'code' | 'pin', raw: string, codeKind: 'sync_key' | 'pin'): string {
  const clean = raw.trim();
  if (which === 'code') return clean.replace(/\s+/g, '');
  if (codeKind === 'sync_key') return clean.toUpperCase().replace(/\s+/g, '').slice(0, 29);
  const digits = clean.replace(/\D+/g, '').slice(0, 8);
  return digits || clean.slice(0, 8);
}

type ApAddr = Pick<ApState, 'currentMode' | 'lanProto' | 'lanIp' | 'lanGateway'>;

/** Join form values before the user edits them. */
export interface JoinPrefill {
  apProto: 'static' | 'dhcp';
  apIp: string;
  apGw: string;
  monitorIp: string;
  /** Address fields start editable (false when the router already is an AP: keep what works). */
  editAp: boolean;
}

/**
 * Join form values from the Gateway's preview_join answer. A router already in AP mode keeps its
 * current address and gateway; a new one gets the Gateway's suggestion. Monitor mode keeps the
 * current address unless it conflicts.
 */
export function prefillFromPreview(p: JoinPreview, ap: ApAddr | null): JoinPrefill {
  const alreadyAp = Boolean(p.already_ap_mode || ap?.currentMode === 'wired_ap');
  const apIp = alreadyAp ? p.current_ip || ap?.lanIp || p.suggested_ip : p.suggested_ip || suggestSatIp(p.current_ip);
  const apGw = alreadyAp ? p.current_gw || ap?.lanGateway || p.main_ip : p.main_ip || suggestGw(apIp);
  return {
    apProto: ap?.lanProto === 'dhcp' ? 'dhcp' : 'static',
    apIp,
    apGw,
    monitorIp: p.ip_conflict === 'ok' ? p.current_ip || ap?.lanIp || p.suggested_ip : p.suggested_ip,
    editAp: !alreadyAp
  };
}

/** Adopt form values from this router's own LAN when the Gateway gave no preview (older flux-mesh). */
export function prefillFromApState(ap: ApAddr): Pick<JoinPrefill, 'apProto' | 'apIp' | 'apGw'> {
  const apIp = suggestSatIp(ap.lanIp);
  return { apProto: ap.lanProto === 'dhcp' ? 'dhcp' : 'static', apIp, apGw: ap.lanGateway || suggestGw(apIp) };
}

export type JoinStep = 'choose' | 'adopt' | 'monitor_conflict';

export const joinModalTitle = (step: JoinStep): string =>
  step === 'adopt'
    ? 'Adopt router (Wired Access Point)'
    : step === 'monitor_conflict'
      ? 'Resolve Monitored AP IP conflict'
      : 'Add router to mesh';
