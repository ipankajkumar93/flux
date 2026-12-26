// Internet limits (block, parental pause/schedule, bandwidth) held by each router Flux manages.
// Each router's own config is the source of truth: limits for devices that a Monitored AP routes
// live on that AP (lib/controlPlacement.ts), so the Gateway reads them from there and keeps no copy.
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { getBeaconClient } from './beaconSession';
import { clearDevice, loadParental, type ParentalRule } from './parental';
import { loadBlockRules, loadReservations, type BlockRule, type Reservation } from './devices';
import type { FleetDeviceRow } from './fleet';
import { loadBandwidthState, removeBandwidthLimit, type BandwidthLimit } from './bandwidth';
import {
  controlGate, targetOwner, withExistingOwner, type ControlGate, type ControlTarget
} from './controlPlacement';
import type { BeaconAuthState } from './beaconSession';

export interface RouterControls {
  owner: string;
  parental: Record<string, ParentalRule>;
  blocks: Record<string, BlockRule>;
  bw: Record<string, BandwidthLimit>;
  flowOffloading: boolean;
  /** Static IPs + friendly names (DHCP hosts) this router hands out. */
  reservations: Record<string, Reservation>;
}

/** Limits keyed by owner router IP. */
export type FleetControls = Record<string, RouterControls>;

export interface DeviceLimits {
  blocked: boolean;
  blockId: string | null;
  parental: ParentalRule | undefined;
  bw: BandwidthLimit | undefined;
}

const NO_LIMITS: DeviceLimits = { blocked: false, blockId: null, parental: undefined, bw: undefined };

export function clientForOwner(owner: string, selfIp: string): UbusClient {
  return !owner || owner === selfIp ? defaultUbusClient : getBeaconClient(owner);
}

/** Client for the router a device is connected to (Wi-Fi kick goes to the AP hosting it). */
export function clientForAp(apIp: string, selfIp: string): UbusClient {
  return clientForOwner(apIp === 'offline' ? '' : apIp, selfIp);
}

export function clientForTarget(target: ControlTarget): UbusClient {
  return target.kind === 'self' ? defaultUbusClient : getBeaconClient(target.ip);
}

export async function loadRouterControls(owner: string, client: UbusClient): Promise<RouterControls> {
  const [parental, blocks, bwState, reservations] = await Promise.all([
    loadParental(client),
    loadBlockRules(client),
    loadBandwidthState(client),
    loadReservations(client).catch(() => [] as Reservation[])
  ]);
  return {
    owner,
    parental,
    blocks: Object.fromEntries(blocks.map((b) => [b.mac, b])),
    bw: bwState.limits,
    flowOffloading: bwState.flowOffloading,
    reservations: Object.fromEntries(reservations.map((r) => [r.mac, r]))
  };
}

/**
 * This router plus every node that is signed in and online. A node that does not answer is left
 * out: its limits are unknown, which is different from "none" (callers say so instead of hiding it).
 */
export async function loadFleetControls(
  selfIp: string,
  nodes: { ip: string; authenticated: boolean; reachable: boolean }[],
  self: UbusClient = defaultUbusClient
): Promise<FleetControls> {
  const readable = nodes.filter((n) => n.ip && n.ip !== selfIp && n.authenticated && n.reachable);
  const [own, ...remote] = await Promise.all([
    loadRouterControls(selfIp, self),
    ...readable.map((n) => loadRouterControls(n.ip, getBeaconClient(n.ip)).catch(() => null))
  ]);
  const out: FleetControls = { [selfIp]: own };
  for (const r of remote) if (r) out[r.owner] = r;
  return out;
}

/** What one router holds for a device. */
export function limitsAt(controls: FleetControls, owner: string, mac: string): DeviceLimits {
  const r = controls[owner];
  if (!r) return NO_LIMITS;
  const m = mac.toUpperCase();
  const block = r.blocks[m];
  return { blocked: Boolean(block?.enabled), blockId: block?.id ?? null, parental: r.parental[m], bw: r.bw[m] };
}

/** Every router holding any rule (active or not) for a device, so leftovers can be cleaned up. */
export function ownersOf(controls: FleetControls, mac: string): string[] {
  const m = mac.toUpperCase();
  return Object.values(controls)
    .filter((r) => r.blocks[m] || r.parental[m]?.ids.length || r.bw[m])
    .map((r) => r.owner);
}

/** Combined view for badges: a device is paused if any router pauses it. */
export function mergedLimits(controls: FleetControls, mac: string): DeviceLimits {
  const all = Object.keys(controls).map((o) => limitsAt(controls, o, mac));
  const rules = all.map((l) => l.parental).filter((p): p is ParentalRule => Boolean(p));
  const paused = rules.some((p) => p.paused);
  const scheduledRule = rules.find((p) => p.scheduled);
  const base = scheduledRule ?? rules.find((p) => p.paused) ?? rules[0];
  const blockedAt = all.find((l) => l.blocked) ?? all.find((l) => l.blockId);
  const bw = all.find((l) => l.bw?.enabled)?.bw ?? all.find((l) => l.bw)?.bw;
  return {
    blocked: Boolean(blockedAt?.blocked),
    blockId: blockedAt?.blockId ?? null,
    parental: base && {
      ...base,
      paused,
      scheduled: Boolean(scheduledRule),
      mode: paused ? 'paused' : scheduledRule ? 'scheduled' : 'off'
    },
    bw
  };
}

/** Firewall rule IDs (pause, schedule, block) one router holds for a device. */
function firewallIds(l: DeviceLimits): string[] {
  return [...(l.parental?.ids ?? []), ...(l.blockId ? [l.blockId] : [])];
}

/** Removes every limit one router holds for a device (one firewall apply for the rules). */
export async function removeDeviceLimits(mac: string, limits: DeviceLimits, client: UbusClient): Promise<void> {
  const ids = firewallIds(limits);
  if (ids.length) await clearDevice(ids, client);
  if (limits.bw) await removeBandwidthLimit(mac, client);
}

/** Number of devices one router holds limits for (for the node removal dialog). */
export function limitedDeviceCount(r: RouterControls | undefined): number {
  if (!r) return 0;
  return new Set([...Object.keys(r.blocks), ...Object.keys(r.parental), ...Object.keys(r.bw)]).size;
}

/** Removes every Flux limit on one router (used when the Gateway removes a node and the user asks). */
export async function removeRouterLimits(r: RouterControls, client: UbusClient): Promise<void> {
  const macs = new Set([...Object.keys(r.blocks), ...Object.keys(r.parental), ...Object.keys(r.bw)]);
  const ids = [...macs].flatMap((m) => firewallIds(limitsAt({ [r.owner]: r }, r.owner, m)));
  if (ids.length) await clearDevice(ids, client);
  for (const m of Object.keys(r.bw)) await removeBandwidthLimit(m, client);
}

/** Where a device's limits live right now: its location, or where its limits already are if it is offline. */
export function deviceTarget(
  mac: string,
  controls: FleetControls,
  row: { online: boolean; controlAt?: ControlTarget } | undefined,
  selfIp: string
): ControlTarget {
  const m = mac.toUpperCase();
  const reservedOn = Object.values(controls).filter((r) => r.reservations?.[m]).map((r) => r.owner);
  return withExistingOwner(row?.controlAt ?? { kind: 'self' }, Boolean(row?.online), [...new Set([...ownersOf(controls, mac), ...reservedOn])], selfIp);
}

/** Whether the owner router can be changed now (names, reachability and sign-in passed in explicitly). */
export function deviceGate(
  target: ControlTarget,
  ctx: {
    nodes: { ip: string; name: string; reachable: boolean }[];
    auth: Record<string, BeaconAuthState | undefined>;
    nameOf: (ip: string, fallback?: string) => string;
  }
): ControlGate {
  if (target.kind === 'self') return { ok: true };
  const n = ctx.nodes.find((x) => x.ip === target.ip);
  return controlGate(target, {
    name: ctx.nameOf(target.ip, n?.name || target.ip),
    online: target.kind === 'upstream' || Boolean(n?.reachable),
    authenticated: Boolean(ctx.auth[target.ip]?.authenticated),
    readOnly: Boolean(ctx.auth[target.ip]?.readOnly)
  });
}

/**
 * Runs one change on the router that owns a device's limits, then re-reads that router and throws
 * unless the change is really there: no success toast on a change the router did not keep (AGENTS.md §6).
 */
export async function changeLimits(
  target: ControlTarget,
  selfIp: string,
  mac: string,
  change: (client: UbusClient) => Promise<void>,
  applied: (l: DeviceLimits) => boolean
): Promise<void> {
  const client = clientForTarget(target);
  await change(client);
  const owner = targetOwner(target, selfIp);
  const fresh = await loadRouterControls(owner, client);
  if (!applied(limitsAt({ [owner]: fresh }, owner, mac))) throw new Error(tr('fleetControls.theRouterDidNotKeep', 'the router did not keep the change'));
}

/** Per-MAC views of every router's limits combined (badges, filters and counters). */
export interface LimitMaps {
  blockedByMac: Record<string, boolean>;
  parentalByMac: Record<string, ParentalRule>;
  bwByMac: Record<string, BandwidthLimit>;
}

export function limitMaps(controls: FleetControls): LimitMaps {
  const out: LimitMaps = { blockedByMac: {}, parentalByMac: {}, bwByMac: {} };
  const macs = new Set(Object.values(controls).flatMap((r) => [...Object.keys(r.blocks), ...Object.keys(r.parental), ...Object.keys(r.bw)]));
  for (const m of macs) {
    const l = mergedLimits(controls, m);
    if (l.blocked) out.blockedByMac[m] = true;
    if (l.parental) out.parentalByMac[m] = l.parental;
    if (l.bw) out.bwByMac[m] = l.bw;
  }
  return out;
}

export async function loadLimitMaps(
  selfIp: string,
  nodes: { ip: string; authenticated: boolean; reachable: boolean }[],
  self: UbusClient = defaultUbusClient
): Promise<LimitMaps> {
  return limitMaps(await loadFleetControls(selfIp, nodes, self));
}

/**
 * Friendly name + static IP for devices a node routes come from that node's DHCP (it hands out
 * their addresses; the Gateway's reservations do nothing for them). Pure: returns new rows.
 * Rows the Gateway serves keep the Gateway's reservation; node reservations for devices that are
 * offline are added as offline rows so they can still be edited or removed.
 */
export function withNodeReservations(rows: FleetDeviceRow[], controls: FleetControls, selfIp: string): FleetDeviceRow[] {
  const seen = new Set(rows.map((r) => r.mac.toUpperCase()));
  const looksAuto = (name: string, row: FleetDeviceRow) => !name || name === row.mac || name === row.ip;
  const out = rows.map((row) => {
    const owner = targetOwner(deviceTarget(row.mac, controls, row, selfIp), selfIp);
    if (owner === selfIp) return row;
    const res = controls[owner]?.reservations?.[row.mac.toUpperCase()];
    return {
      ...row,
      reservedIp: res?.ip || null,
      reserveId: res?.id || null,
      draftIp: res?.ip || row.ip,
      name: res?.name && looksAuto(row.name, row) ? res.name : row.name
    };
  });
  for (const r of Object.values(controls)) {
    if (r.owner === selfIp) continue;
    for (const res of Object.values(r.reservations ?? {})) {
      if (seen.has(res.mac)) continue;
      seen.add(res.mac);
      out.push(offlineReservationRow(res, r.owner));
    }
  }
  return out;
}

/** A device known only from a node's reservation (not connected right now). */
export function offlineReservationRow(res: Reservation, owner: string): FleetDeviceRow {
  return {
    mac: res.mac, name: res.name || res.mac, ip: res.ip, online: false, band: '?', signal: 0, kind: 'd-generic',
    reservedIp: res.ip || null, reserveId: res.id, draftIp: res.ip, blocked: false, blockId: null,
    apIp: 'offline', apName: 'Offline', vlanId: '—', portLabel: '', linkSpeedMbps: null,
    downMbps: null, upMbps: null, rxBytes: null, txBytes: null, controlAt: { kind: 'node', ip: owner }
  };
}

/** Where a device's per-device settings (limits, static IP, name) live, the client for it, and whether it can be changed now. */
export function deviceRouter(
  mac: string,
  controls: FleetControls,
  row: { online: boolean; controlAt?: ControlTarget } | undefined,
  selfIp: string,
  gateCtx: Parameters<typeof deviceGate>[1]
): { target: ControlTarget; client: UbusClient; gate: ControlGate } {
  const target = deviceTarget(mac, controls, row, selfIp);
  return { target, client: clientForTarget(target), gate: deviceGate(target, gateCtx) };
}
