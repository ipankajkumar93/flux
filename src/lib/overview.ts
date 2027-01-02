// Overview (NetworkMap) pure helpers: client merge, labels, meters, DNS summary, topology geometry.
// The screen and its parts in src/components/overview/ hold no logic of their own beyond wiring.
import type { Band, Client } from './clients';
import type { BoardInfo, HardwareTelemetry, SysInfo, WanStatus } from './net';
import type { DnsCfg } from './lan';
import { apRoleClass, formatSelfRouterLabel, type FleetBeaconNode, type FleetSnapshot } from './fleet';
import type { LimitMaps } from './fleetControls';
import type { SpeedTestResult, WanEvent } from './monitor';
import type { WifiRadio } from './wireless';
import { getDeviceStatusBadges, type DeviceStatusBadge } from './devices';

/** Topology poll period, shared by the timer and its <AutoRefreshBadge> countdown. */
export const TOPOLOGY_POLL_MS = 5000;
/** Every 12th light poll also re-reads the board and every node (about once a minute). */
export const FULL_NODE_SCAN_EVERY = 12;
/** A session snapshot older than this is ignored (the page shows that it is loading instead). */
export const SNAPSHOT_MAX_AGE_MS = 5 * 60_000;
/** Hardware telemetry before (or without) a reply. */
export const EMPTY_TELEMETRY: HardwareTelemetry = { ports: [], conntrackCount: null, conntrackMax: null, tempC: null };

/** Last good Overview data for this tab session, rendered at once on a revisit. */
export interface OverviewSnapshot {
  at: number;
  board: BoardInfo | null;
  sys: SysInfo | null;
  wan: WanStatus | null;
  clients: Client[];
  radios: WifiRadio[];
  hw: HardwareTelemetry;
  dnsCfg: DnsCfg | null;
  limits: LimitMaps;
  wanEvents: WanEvent[];
  latestSpeedTest: SpeedTestResult | null;
  diag: string;
  fleet: FleetSnapshot | null;
}

/** Where a device is attached, from the fleet snapshot. */
export interface ApInfo {
  apName: string;
  apIp: string;
  vlanId: string;
  portLabel: string;
  linkSpeedMbps: number | null;
}

/** One page of the Physical Ports pager: page 0 is this router, then each Adopted / Monitored AP. */
export interface PortPage {
  ip: string;
  name: string;
  cls: string;
  self: boolean;
}

/** Compact age of a speed-test result (`ts` is epoch seconds). */
export function speedTestAgo(ts: number, nowMs = Date.now()): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const s = Math.max(0, Math.floor(nowMs / 1000 - ts));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Meter colour class for a usage percentage. */
/** Router temperature tone (°C). Generic thresholds: most SoCs throttle around 85–105 °C. */
export function tempTone(c: number | null | undefined): 'ok' | 'warn' | 'crit' {
  if (c == null) return 'ok';
  if (c >= 85) return 'crit';
  if (c >= 70) return 'warn';
  return 'ok';
}

export function meterTone(pct: number | null | undefined): 'ok' | 'warn' | 'crit' {
  if (pct == null) return 'ok';
  if (pct >= 90) return 'crit';
  if (pct >= 75) return 'warn';
  return 'ok';
}

/** Port tooltip label for a MAC seen on a port: "MAC · name (ip)", or the MAC alone when unknown. */
export function clientLabelForMac(clients: readonly Client[], mac: string): string {
  const c = clients.find((x) => x.mac === mac);
  if (!c) return mac;
  const label = c.name && c.name !== c.ip && c.name !== mac ? `${c.name} (${c.ip})` : c.ip;
  return label ? `${mac} · ${label}` : mac;
}

/** DNS servers in use: custom servers first (alone when the ISP's are ignored), then the WAN's. */
export function activeDnsServers(
  dnsCfg: Pick<DnsCfg, 'servers' | 'noresolv'> | null,
  wanDns: readonly string[] | undefined
): string[] {
  const custom = (dnsCfg?.servers ?? []).map((s) => s.trim()).filter((s) => s && !s.startsWith('/'));
  const upstream = (wanDns ?? []).map((s) => s.trim()).filter(Boolean);
  const list = custom.length ? (dnsCfg?.noresolv ? custom : [...custom, ...upstream]) : upstream;
  return [...new Set(list)];
}

type FleetDevice = FleetSnapshot['devices'][number];

function clientOf(d: FleetDevice, mac: string): Client {
  return {
    id: mac,
    mac,
    name: d.name,
    ip: d.ip,
    band: d.band,
    signal: d.signal,
    signalDbm: d.signalDbm,
    ifname: d.ifname,
    kind: d.kind
  };
}

const byName = (a: Client, b: Client) => a.name.localeCompare(b.name);

/**
 * Online clients after a fleet snapshot. On an access point (agent) only the devices on this router
 * count. Otherwise this router's list keeps its entries and gains every online device a node saw that
 * it does not know, sorted by name so nodes mix naturally.
 */
export function mergeFleetClients(
  clients: readonly Client[],
  snap: Pick<FleetSnapshot, 'meshRole' | 'gatewayIp' | 'devices'>
): Client[] {
  if (snap.meshRole === 'agent') {
    return snap.devices
      .filter((d) => d.online && d.apIp === snap.gatewayIp)
      .map((d) => clientOf(d, d.mac.toUpperCase()))
      .sort(byName);
  }
  const known = new Set(clients.map((c) => c.mac.toUpperCase()));
  const merged = [...clients];
  for (const d of snap.devices) {
    const m = d.mac.toUpperCase();
    if (!d.online || known.has(m)) continue;
    known.add(m);
    merged.push(clientOf(d, m));
  }
  return merged.sort(byName);
}

/** Label of this router in the fleet: its shared-store name when known, else the snapshot's label. */
export function gatewayLabel(
  snap: Pick<FleetSnapshot, 'gatewayIp' | 'selfLabel' | 'meshRole'> | null,
  nameOf: (ip: string, fallback: string) => string,
  format: (name: string, role: string) => string
): string {
  if (!snap) return 'Gateway';
  const n = nameOf(snap.gatewayIp, '');
  return n ? format(n, snap.meshRole) : snap.selfLabel;
}

/** Attachment of every fleet device, by upper-case MAC. */
export function fleetApMap(
  snap: Pick<FleetSnapshot, 'gatewayIp' | 'devices'> | null,
  gatewayApLabel: string,
  nameOf: (ip: string, fallback: string) => string
): Record<string, ApInfo> {
  if (!snap) return {};
  return Object.fromEntries(
    snap.devices.map((d): [string, ApInfo] => {
      const apIp = d.apIp || snap.gatewayIp;
      const apName = !d.online ? d.apName : apIp === snap.gatewayIp ? gatewayApLabel : nameOf(apIp, d.apName);
      return [
        d.mac.toUpperCase(),
        {
          apName: apName || gatewayApLabel,
          apIp,
          vlanId: d.vlanId || '—',
          portLabel: d.portLabel || '',
          linkSpeedMbps: d.linkSpeedMbps ?? null
        }
      ];
    })
  );
}

/** Clients whose name, IP, MAC or AP name contains the query (case-insensitive). */
export function filterClients(clients: Client[], query: string, apNameOf: (mac: string) => string): Client[] {
  if (!query.trim()) return clients;
  const q = query.toLowerCase();
  return clients.filter(
    (c) =>
      c.name.toLowerCase().includes(q) ||
      c.ip.toLowerCase().includes(q) ||
      c.mac.toLowerCase().includes(q) ||
      apNameOf(c.mac).toLowerCase().includes(q)
  );
}

/** Status badges (Blocked, Paused, Parental, Limited) of one device. */
export function deviceBadges(limits: LimitMaps, mac: string): DeviceStatusBadge[] {
  const k = mac.toUpperCase();
  return getDeviceStatusBadges({
    blocked: limits.blockedByMac[k] ?? false,
    parental: limits.parentalByMac[k] ?? null,
    bandwidth: limits.bwByMac[k] ?? null
  });
}

/** Signal bars lit for a 0–4 signal level. */
export function signalBars(sig: number): boolean[] {
  return [1, 2, 3, 4].map((n) => n <= sig);
}

/** Next pager index, wrapping both ways. */
export function stepIndex(idx: number, dir: 1 | -1, len: number): number {
  return (idx + dir + len) % len;
}

// ---- topology geometry (SVG user units) ----
// DEV_TOP: hub centre to the first device row. RAIL_DROP / RAIL_R: an expanded hub's links run down a short
// trunk to a horizontal rail RAIL_DROP below the hub label, then drop to each device (corners of radius RAIL_R).
export const TOPO = {
  VW: 800,
  RX: 400,
  Y: 355,
  HUB_SPREAD: 660,
  DEV_SPREAD: 680,
  DEV_PER_ROW: 8,
  DEV_TOP: 180,
  RAIL_DROP: 40,
  RAIL_R: 12
} as const;
export const BAND_ORDER: Band[] = ['5', '24', '6', 'wired', '?'];

function spreadX(i: number, n: number, spread: number): number {
  return n <= 1 ? TOPO.RX : TOPO.RX - spread / 2 + (spread / (n - 1)) * i;
}

/** x of hub `i` of `n`. */
export function hubX(i: number, n: number): number {
  return spreadX(i, n, TOPO.HUB_SPREAD);
}

/** x of expanded device `i` of `total` (rows of DEV_PER_ROW, each row centred). */
export function devX(i: number, total: number): number {
  const col = i % TOPO.DEV_PER_ROW;
  const row = Math.floor(i / TOPO.DEV_PER_ROW);
  const len = Math.min(TOPO.DEV_PER_ROW, total - row * TOPO.DEV_PER_ROW);
  return spreadX(col, len, TOPO.DEV_SPREAD);
}

/** Row spacing of the expanded nodes: beacons carry a second label line. */
export function rowGapFor(expanded: Band | 'beacons' | null): number {
  return expanded === 'beacons' ? 114 : 100;
}

/** y of expanded device `i`. */
export function devY(i: number, rowGap: number): number {
  return TOPO.Y + TOPO.DEV_TOP + Math.floor(i / TOPO.DEV_PER_ROW) * rowGap;
}

/** SVG height: hubs only, or hubs plus the rows of the expanded group. */
export function topoHeight(expanded: Band | 'beacons' | null, count: number): number {
  const rows = Math.ceil(count / TOPO.DEV_PER_ROW) || 0;
  return TOPO.Y + 70 + (expanded ? TOPO.DEV_TOP - 5 + Math.max(0, rows - 1) * rowGapFor(expanded) : 0);
}

/**
 * SVG paths from an expanded hub at `hubX` to its devices (`pts`, same order as drawn), as a tree: trunk down
 * from the hub, along a shared rail, then a vertical drop onto each device with rounded corners. Drops sit a
 * full device spacing apart however many devices there are; every path runs top to bottom (flow direction).
 */
export function devLinks(hubX: number, pts: readonly { x: number; y: number }[]): string[] {
  const sy = TOPO.Y + 58;
  const rail = sy + TOPO.RAIL_DROP;
  return pts.map(({ x, y }) => {
    const dx = x - hubX;
    if (Math.abs(dx) < 1) return `M${hubX},${sy} V${y - 24}`;
    const s = Math.sign(dx);
    const r = Math.min(TOPO.RAIL_R, Math.abs(dx) / 2);
    return `M${hubX},${sy} V${rail - r} Q${hubX},${rail} ${hubX + s * r},${rail} H${x - s * r} Q${x},${rail} ${x},${rail + r} V${y - 24}`;
  });
}

/** One hub of the topology: a client band, or the Beacons group. */
export interface TopoHub {
  kind: 'band' | 'beacons';
  key: Band | 'beacons';
  label: string;
  color: string;
  count: number;
}

/** Clients attached directly to this router for the topology hubs (AP clients live under Beacons). */
export const topologyClients = (
  clients: readonly Client[],
  { gatewayIp, apByMac }: Pick<FleetView, 'gatewayIp' | 'apByMac'>
): Client[] =>
  clients.filter((c) => {
    const ip = gatewayIp && apByMac[c.mac.toUpperCase()]?.apIp;
    return ip ? ip === gatewayIp : !c.viaAp;
  });

/** Hubs in fixed band order (empty bands left out), then Beacons when the fleet has any. */
export function topologyHubs(
  clients: readonly Client[],
  beaconCount: number,
  names: Record<Band, string>,
  strokes: Record<Band, string>
): TopoHub[] {
  const hubs: TopoHub[] = BAND_ORDER.map((band) => ({ band, count: clients.filter((c) => c.band === band).length }))
    .filter((g) => g.count > 0)
    .map((g) => ({ kind: 'band', key: g.band, label: names[g.band], color: strokes[g.band], count: g.count }));
  if (beaconCount)
    hubs.push({ kind: 'beacons', key: 'beacons', label: 'Beacons', color: 'var(--band-beacon)', count: beaconCount });
  return hubs;
}

/** Link label of a node in the topology: wireless with its signal, or the wired link speed. */
export function beaconLinkText(
  b: Pick<FleetBeaconNode, 'backhaul' | 'signal' | 'linkSpeedMbps'>,
  formatSpeed: (mbps: number | null) => string
): string {
  if (b.backhaul === 'wireless') return b.signal != null ? `Wireless (${b.signal} dBm)` : 'Wireless';
  return formatSpeed(b.linkSpeedMbps) || 'Wired';
}

/** Backhaul row of the node detail panel. */
export function beaconBackhaulText(
  b: Pick<FleetBeaconNode, 'backhaul' | 'signal' | 'port' | 'linkSpeedMbps'>,
  formatSpeed: (mbps: number | null) => string
): string {
  if (b.backhaul === 'wireless') return b.signal != null ? `Wireless (${b.signal} dBm)` : 'Wireless';
  return `Wired${b.port ? ` · ${b.port}` : ''}${b.linkSpeedMbps ? ` (${formatSpeed(b.linkSpeedMbps)})` : ''}`;
}

/** "a.b.c.d/nn" (or the bare address without a mask), "—" without an address. */
export function ipWithMask(ip: string | null | undefined, mask: number | undefined): string {
  return ip ? `${ip}${mask != null ? `/${mask}` : ''}` : '—';
}

type NameOf = (ip: string, fallback: string) => string;

/** What the Overview shows of the fleet, with names from the shared store. */
export interface FleetView {
  /** Adopted / Monitored APs. */
  beacons: FleetBeaconNode[];
  gatewayIp: string;
  gatewayApLabel: string;
  apByMac: Record<string, ApInfo>;
  /** Role badge class of a router address (Gateway, Adopted AP, Monitored AP, offline). */
  roleCls: (ip: string) => string;
  /** Physical Ports pager: page 0 is always this router, then each Adopted / Monitored AP. */
  portPages: PortPage[];
}

export function fleetView(snap: FleetSnapshot | null, nameOf: NameOf): FleetView {
  const beacons = (snap?.beacons ?? []).map((b): FleetBeaconNode => ({ ...b, name: nameOf(b.ip, b.name) }));
  const gatewayApLabel = gatewayLabel(snap, nameOf, formatSelfRouterLabel);
  const self = snap
    ? { ip: snap.gatewayIp, role: snap.meshRole, mode: snap.meshMode, controllerIp: snap.controllerIp }
    : undefined;
  const roleCls = (ip: string) => apRoleClass(beacons, ip, self);
  const gatewayIp = snap?.gatewayIp ?? '';
  return {
    beacons,
    gatewayIp,
    gatewayApLabel,
    apByMac: fleetApMap(snap, gatewayApLabel, nameOf),
    roleCls,
    portPages: [
      { ip: gatewayIp, name: gatewayApLabel, cls: roleCls(gatewayIp || 'gateway'), self: true },
      ...beacons.filter((b) => b.ip).map((b) => ({ ip: b.ip, name: b.name || b.ip, cls: roleCls(b.ip), self: false }))
    ]
  };
}

/** Detail panel heading for the topology selection ('router', 'internet', a beacon or a device). */
export function detailTitle(selected: string, beaconName: string | null): string {
  if (selected === 'router') return 'This Router';
  if (selected === 'internet') return 'Internet';
  if (beaconName !== null) return beaconName || 'Beacon';
  return 'Device';
}

/** The "Where to verify in LuCI" table. */
export const OVERVIEW_LUCI_ROWS = [
  {
    what: 'Router overview, hardware port status, WAN status, radios & connected devices',
    luci: 'Status → Overview (edit via Network → Interfaces / Wireless / Switch)'
  }
];
