// Where a device's internet limits (block, pause, schedule, bandwidth) have to live.
//
// A firewall rule keyed by a device's MAC only matches on the router that *forwards* that device's
// traffic. That is the Gateway for every device bridged onto one of its networks (its own Wi-Fi and
// ports, Adopted APs, Monitored APs running as access points). A Monitored AP that routes its own
// subnet (router mode, NAT) hides its devices: the Gateway only ever sees the AP's MAC, so the
// limit must live on that AP. Verified on OpenWrt 25.12.6: an access-point node holds its default
// route on `lan` (towards the Gateway), the Gateway on its WAN interface.
import { ip4ToInt, isIpv4 } from './validate';
import type { UbusClient } from './ubus';
import { InterfaceDump, callChecked, getUciConfig, noUci } from './schemas';

export interface RouterAddressing {
  subnets: { iface: string; net: number; prefix: number }[];
  /** Interfaces holding a default route (the way out to the internet). */
  upstream: string[];
}

const maskOf = (prefix: number): number => (prefix <= 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);

/** One entry of `network.interface dump` (untrusted: fields unchecked). */
interface DumpIface {
  interface?: unknown;
  up?: unknown;
  'ipv4-address'?: unknown;
  route?: unknown;
}

/** Reads `network.interface dump` into subnets and upstream interfaces (untrusted input). */
export function parseAddressing(dump: unknown): RouterAddressing {
  const raw = (dump as { interface?: unknown } | null)?.interface;
  const list: DumpIface[] = Array.isArray(raw) ? (raw as DumpIface[]) : [];
  const subnets: RouterAddressing['subnets'] = [];
  const upstream: string[] = [];
  for (const i of list) {
    const iface = String(i?.interface ?? '');
    if (!iface || i?.up === false || iface === 'loopback') continue;
    for (const a of Array.isArray(i['ipv4-address']) ? i['ipv4-address'] : []) {
      const prefix = Number(a?.mask);
      if (!isIpv4(String(a?.address ?? '')) || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) continue;
      subnets.push({ iface, net: (ip4ToInt(String(a.address)) & maskOf(prefix)) >>> 0, prefix });
    }
    const routes: { target?: unknown; mask?: unknown }[] = Array.isArray(i?.route) ? i.route : [];
    if (routes.some((r) => r?.target === '0.0.0.0' && Number(r?.mask) === 0)) upstream.push(iface);
  }
  return { subnets, upstream };
}

/**
 * How this router reaches `ip`: `local` = a network it serves itself (it forwards that device's
 * internet traffic), `upstream` = the network it uses to get online (someone else forwards it),
 * `unknown` = no IPv4 or not on any of its networks.
 */
export type IpReach = 'local' | 'upstream' | 'unknown';

export function classifyIp(ip: string, addressing: RouterAddressing): IpReach {
  if (!isIpv4(ip)) return 'unknown';
  const n = ip4ToInt(ip);
  let best: { iface: string; prefix: number } | null = null;
  for (const s of addressing.subnets) {
    if (((n & maskOf(s.prefix)) >>> 0) !== s.net) continue;
    if (!best || s.prefix > best.prefix) best = s;
  }
  if (!best) return 'unknown';
  return addressing.upstream.includes(best.iface) ? 'upstream' : 'local';
}

const listOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? v.trim().split(/\s+/) : [];

/** Firewall zone that holds the upstream interface; `wan` when it cannot be told. */
export function upstreamZone(firewall: Record<string, Record<string, unknown>>, upstreamIfaces: string[]): string {
  for (const s of Object.values(firewall ?? {})) {
    if (s?.['.type'] !== 'zone' || !s.name) continue;
    if (listOf(s.network).some((n) => upstreamIfaces.includes(n))) return String(s.name);
  }
  return 'wan';
}

/** fw4 rule that rejects every forwarded packet from `mac` towards the internet, from any zone. */
export function internetRule(name: string, mac: string, destZone: string): Record<string, string> {
  // `src '*'`: a device on Guest or IoT Wi-Fi must be limited too (the old `src 'lan'` missed them).
  return { name, src: '*', dest: destZone, src_mac: mac.toUpperCase(), proto: 'all', target: 'REJECT', enabled: '1' };
}

/** Re-reads the router's routes and zones right before a write (read-modify-write, AGENTS.md §3). */
export async function loadUpstreamZone(client: UbusClient): Promise<string> {
  const [dump, fw] = await Promise.all([
    callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client).catch(() => null),
    getUciConfig('firewall', client).catch(noUci)
  ]);
  return upstreamZone(fw, parseAddressing(dump).upstream);
}

/**
 * The router a device's limits must be written to, as seen from the router this UI talks to.
 * - `self`: this router forwards the device's internet traffic.
 * - `node`: a router of this Gateway routes the device itself (router-mode Monitored AP).
 * - `upstream`: viewed on an AP, but the Gateway forwards this device (manage it there).
 */
export type ControlTarget = { kind: 'self' } | { kind: 'node'; ip: string } | { kind: 'upstream'; ip: string };

export function resolveControlTarget(o: {
  deviceIp: string;
  /** Router the device is connected to (fleet `apIp`); '' or 'offline' when unknown. */
  apIp: string;
  selfIp: string;
  isAgent: boolean;
  controllerIp: string;
  self: RouterAddressing | null;
}): ControlTarget {
  const reach = o.self ? classifyIp(o.deviceIp, o.self) : 'unknown';
  if (o.isAgent) {
    return reach === 'upstream' && o.controllerIp ? { kind: 'upstream', ip: o.controllerIp } : { kind: 'self' };
  }
  if (reach === 'local') return { kind: 'self' };
  const onNode = Boolean(o.apIp && o.apIp !== 'offline' && o.apIp !== o.selfIp);
  return onNode ? { kind: 'node', ip: o.apIp } : { kind: 'self' };
}

/**
 * A device that is not connected anywhere right now is managed where its limits already are, so a
 * paused device that is offline can still be resumed on the node that paused it.
 */
export function withExistingOwner(
  target: ControlTarget, online: boolean, owners: string[], selfIp: string
): ControlTarget {
  if (online || target.kind !== 'self' || owners.includes(selfIp)) return target;
  return owners[0] ? { kind: 'node', ip: owners[0] } : target;
}

/** Router IP that owns the limits for `target` (`selfIp` for this router). */
export function targetOwner(target: ControlTarget, selfIp: string): string {
  return target.kind === 'self' ? selfIp : target.ip;
}

export type ControlGate = { ok: true } | { ok: false; reason: string; signInIp?: string };

/**
 * Whether limits can be changed for a device right now. Changes are never queued: a pause that is
 * shown but not enforced would be a false success (AGENTS.md §6), so an unreachable or signed-out
 * router blocks the action with the reason instead.
 */
export function controlGate(
  target: ControlTarget,
  router: { name: string; online: boolean; authenticated: boolean; readOnly: boolean }
): ControlGate {
  if (target.kind === 'self') return { ok: true };
  if (target.kind === 'upstream') {
    return { ok: false, reason: `This device gets online through the Gateway (${router.name}), so its limits are set there. Open Flux on the Gateway to change them.` };
  }
  if (!router.online) {
    return { ok: false, reason: `${router.name} is offline. This device's limits live on ${router.name} because it routes the device's internet; change them once it is back.` };
  }
  if (!router.authenticated) {
    return { ok: false, reason: `${router.name} routes this device's internet, so its limits live there. Sign in to ${router.name} to change them.`, signInIp: target.ip };
  }
  if (router.readOnly) {
    return { ok: false, reason: `${router.name} routes this device's internet, but you are signed in to it read-only.` };
  }
  return { ok: true };
}
