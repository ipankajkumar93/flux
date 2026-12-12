// Internet limits (block, parental pause/schedule, bandwidth) held by each router Flux manages.
// Each router's own config is the source of truth: limits for devices that a Monitored AP routes
// live on that AP (lib/controlPlacement.ts), so the Gateway reads them from there and keeps no copy.
import { defaultUbusClient, type UbusClient } from './ubus';
import { getBeaconClient } from './beaconSession';
import { clearDevice, loadParental, type ParentalRule } from './parental';
import { loadBlockRules, type BlockRule } from './devices';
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
  const [parental, blocks, bwState] = await Promise.all([
    loadParental(client),
    loadBlockRules(client),
    loadBandwidthState(client)
  ]);
  return {
    owner,
    parental,
    blocks: Object.fromEntries(blocks.map((b) => [b.mac, b])),
    bw: bwState.limits,
    flowOffloading: bwState.flowOffloading
  };
}

/**
 * This router plus every node that is signed in and online. A node that does not answer is left
 * out: its limits are unknown, which is different from "none" (callers say so instead of hiding it).
 */
export async function loadFleetControls(
  selfIp: string,
  nodes: { ip: string; authenticated: boolean; reachable: boolean }[]
): Promise<FleetControls> {
  const readable = nodes.filter((n) => n.ip && n.ip !== selfIp && n.authenticated && n.reachable);
  const [self, ...remote] = await Promise.all([
    loadRouterControls(selfIp, defaultUbusClient),
    ...readable.map((n) => loadRouterControls(n.ip, getBeaconClient(n.ip)).catch(() => null))
  ]);
  const out: FleetControls = { [selfIp]: self };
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
  return withExistingOwner(row?.controlAt ?? { kind: 'self' }, Boolean(row?.online), ownersOf(controls, mac), selfIp);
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
  if (!applied(limitsAt({ [owner]: fresh }, owner, mac))) throw new Error('the router did not keep the change');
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
  nodes: { ip: string; authenticated: boolean; reachable: boolean }[]
): Promise<LimitMaps> {
  return limitMaps(await loadFleetControls(selfIp, nodes));
}
