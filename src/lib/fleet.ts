// Multi-AP Fleet Telemetry Collector & Topology/Clients Normalizer.
// Tier 1: Gateway-only (flux.mesh, bridge FDB, luci-rpc, optional usteer) — works with 0 beacon logins.
// Tier 2: One batched `flux.ap` JSON-RPC request per signed-in beacon per cycle (default 10s, pauses on hidden tab).
import { tr } from './i18n';
import { DEFAULT_NETMASK, OPENWRT_LAN_IP, TIMEOUT_MS } from './defaults';
import { autoAuthenticateBeacons, getBeaconAuthState, getBeaconClient } from './beaconSession';
import { notePairing } from './meshPairing';
import { buildTopologyScope, resolveClients, stripLocalDomain, type Client, type DeviceKind, type Band, type TopologyScope, MAC_RE } from './clients';
import { loadBlockedByMac, loadDevices, type DeviceRow } from './devices';
import { csvCell } from './csv';
import { isIpInNetmask } from './meshCrypto';
import { extractDnsmasqDomain, getBoard, getWan, formatBytes, pickWirelessStatus, savedDeviceNames, WIRELESS_STATUS_REQS, type BoardInfo } from './net';
import { registerLogoutHook, type BatchReq, type UbusClient } from './ubus';
import { sharedReads } from './sharedReads';
import { isRouterLink } from './routerLinks';
import { isIpv4 } from './validate';
import { parseAddressing, resolveControlTarget, type ControlTarget } from './controlPlacement';
import { noteNodeName, noteSelfIp } from './nodeNames';
import {
  BoardInfo as BoardInfoReply,
  DeviceStatusMap,
  type InterfaceStatus,
  type WirelessRadio,
  HostapdClients,
  DhcpLeases,
  FluxClients,
  HostHints,
  InterfaceDump,
  MeshNodes,
  MeshStatus,
  UciSectionReply,
  batchReply,
  callChecked,
  getUciConfig,
  getUciSection,
  noUci,
  optStr,
  type DeviceStatus,
  type UciSection
} from './schemas';

export const FLEET_DEFAULT_POLL_MS = 10_000;

export function formatGatewayLabel(hostname?: string): string {
  const clean = String(hostname || '').trim();
  if (!clean || clean.toLowerCase() === 'gateway') return 'Gateway';
  return `Gateway (${clean})`;
}

export function formatSelfRouterLabel(hostname?: string, meshRole?: string): string {
  if (meshRole === 'agent') return String(hostname || '').trim() || 'AP';
  return formatGatewayLabel(hostname);
}

export interface FleetBeaconNode {
  ip: string;
  name: string;
  role: 'controller' | 'agent' | 'standalone';
  mode: 'adopt' | 'monitor';
  backhaul: 'wired' | 'wireless';
  port: string;
  linkSpeedMbps: number | null;
  signal: number | null;
  profileRev: string;
  fluxVersion: string;
  model: string;
  authenticated: boolean;
  reachable: boolean;
  clientCount: number;
  self?: boolean;
  unmanagedSwitchBehind?: boolean;
}

export interface FleetDeviceRow extends DeviceRow {
  apIp: string;       // Gateway LAN IP or Beacon IP owning this device ('offline' if none)
  apName: string;     // Human label e.g. 'Gateway (OpenWrt)' or 'office-beacon'
  vlanId: string;     // Resolved VLAN ID or '—'
  portLabel: string;  // Edge port name (e.g. 'lan2') when wired/attributable
  linkSpeedMbps: number | null;
  downMbps: number | null;
  upMbps: number | null;
  rxBytes: number | null;
  txBytes: number | null;
  /** Router whose firewall must hold this device's internet limits (lib/controlPlacement.ts). */
  controlAt: ControlTarget;
}

export interface FleetSnapshot {
  gatewayIp: string;
  gatewayName: string;
  selfLabel: string;
  gatewayModel: string;
  gatewayProfileRev: string;
  meshRole: string;
  meshMode: string;
  controllerIp: string;
  controllerLabel: string;
  beacons: FleetBeaconNode[];
  devices: FleetDeviceRow[];
  hasUnauthenticatedBeacons: boolean;
  unauthenticatedIps: string[];
  collectedAt: number;
}

export interface ByteRateSample {
  rxBytes: number;
  txBytes: number;
  tsMs: number;
}

/** Compute positive throughput Mbps between two snapshots; returns null on first sample or counter wrap/reset. */
export function computeByteRateMbps(
  prev: ByteRateSample | undefined,
  curRx: number | null | undefined,
  curTx: number | null | undefined,
  nowMs: number
): { downMbps: number | null; upMbps: number | null; nextSample?: ByteRateSample } {
  if (curRx == null || curTx == null || !Number.isFinite(curRx) || !Number.isFinite(curTx) || curRx < 0 || curTx < 0) {
    return { downMbps: null, upMbps: null };
  }
  const nextSample: ByteRateSample = { rxBytes: curRx, txBytes: curTx, tsMs: nowMs };
  if (!prev || nowMs <= prev.tsMs) return { downMbps: null, upMbps: null, nextSample };
  if (curRx < prev.rxBytes || curTx < prev.txBytes) {
    // Counter wrapped or radio/device restarted — skip rate emission cleanly
    return { downMbps: null, upMbps: null, nextSample };
  }
  const dtSec = (nowMs - prev.tsMs) / 1000;
  if (dtSec < 0.2) return { downMbps: null, upMbps: null, nextSample: prev };
  // For AP->client Wi-Fi (`hostapd get_clients`): txBytes is AP->client (download), rxBytes is client->AP (upload)
  const downMbps = Math.max(0, Number((((curTx - prev.txBytes) * 8) / dtSec / 1e6).toFixed(2)));
  const upMbps = Math.max(0, Number((((curRx - prev.rxBytes) * 8) / dtSec / 1e6).toFixed(2)));
  return { downMbps, upMbps, nextSample };
}

/** Resolve client VLAN ID via hostapd/network interface -> bridge-vlan -> IPv4 subnet -> '—'. */
export function resolveClientVlanId(opts: {
  ifname?: string | undefined;
  ip?: string;
  ssidToNetwork?: Record<string, string>;
  ssid?: string;
  bridgeVlans?: { device: string; vlan: string; ports: string[] }[];
  ifaceSubnets?: { iface: string; ipaddr: string; netmask: string; vlan?: string }[];
  port?: string;
}): string {
  // 1. Direct network/device name suffix (.10, vlan20)
  const netName = (opts.ssid && opts.ssidToNetwork?.[opts.ssid]) || '';
  for (const cand of [opts.ifname || '', netName]) {
    const m = cand.match(/(?:\.|vlan)(\d{1,4})\b/i);
    if (m) return m[1]!; // capture group 1 is mandatory in the regex
  }
  // 2. Match bridge-vlan port membership if port known
  if (opts.port && opts.bridgeVlans?.length) {
    const hit = opts.bridgeVlans.find((bv) =>
      bv.ports.some((p) => p.replace(/:[ut*]+$/i, '').trim() === opts.port)
    );
    if (hit?.vlan) return hit.vlan;
  }
  // 3. Match IPv4 against secondary/VLAN subnets
  if (opts.ip && isIpv4(opts.ip) && opts.ifaceSubnets?.length) {
    for (const sub of opts.ifaceSubnets) {
      if (sub.vlan && sub.ipaddr && sub.netmask && isIpInNetmask(opts.ip, sub.ipaddr, sub.netmask)) {
        return sub.vlan;
      }
    }
  }
  return '—';
}

export interface PortTopologyClassification {
  uplinkPorts: Set<string>;
  portToBeacons: Map<string, string[]>;
  unmanagedSwitchPorts: Set<string>;
}

/** Detect which Gateway ports carry downstream Beacons vs direct edge clients vs unmanaged switches. */
export function classifyGatewayPortTopology(
  beacons: (Pick<FleetBeaconNode, 'ip' | 'port' | 'backhaul'> & { mac?: string | undefined })[],
  gatewayFdb: { mac?: string | undefined; dev?: string | undefined; local?: boolean | undefined }[]
): PortTopologyClassification {
  const macToBeaconIp = new Map<string, string>();
  const portToBeacons = new Map<string, string[]>();

  for (const b of beacons as (Pick<FleetBeaconNode, 'ip' | 'port' | 'backhaul'> & { mac?: string | undefined })[]) {
    if (b.mac && MAC_RE.test(b.mac)) macToBeaconIp.set(b.mac.toUpperCase(), b.ip);
    if (b.port && b.backhaul !== 'wireless') {
      const list = portToBeacons.get(b.port) ?? [];
      if (!list.includes(b.ip)) list.push(b.ip);
      portToBeacons.set(b.port, list);
    }
  }

  for (const entry of gatewayFdb || []) {
    if (!entry?.mac || !entry?.dev || entry.local) continue;
    const mac = String(entry.mac).toUpperCase();
    const bIp = macToBeaconIp.get(mac);
    if (bIp) {
      const dev = String(entry.dev);
      const list = portToBeacons.get(dev) ?? [];
      if (!list.includes(bIp)) list.push(bIp);
      portToBeacons.set(dev, list);
    }
  }

  const uplinkPorts = new Set<string>();
  const unmanagedSwitchPorts = new Set<string>();
  for (const [port, ips] of portToBeacons.entries()) {
    uplinkPorts.add(port);
    if (ips.length > 1) unmanagedSwitchPorts.add(port);
  }
  return { uplinkPorts, portToBeacons, unmanagedSwitchPorts };
}

export interface ClientObservation {
  mac: string;
  nodeIp: string;
  nodeName: string;
  isGateway: boolean;
  band: Band;
  signal: number;
  signalDbm?: number | undefined;
  ifname?: string | undefined;
  portLabel?: string;
  linkSpeedMbps?: number | null;
  rxBytes?: number | null;
  txBytes?: number | null;
  isWifiAssociated: boolean;
  vlanId?: string;
  ip?: string;
  name?: string;
  kind?: DeviceKind;
}

/** Dedupe the same MAC across multiple APs in a single cycle (roaming hysteresis: prefer active Wi-Fi association + stronger RSSI). */
export function dedupeRoamingClients(observations: ClientObservation[]): Map<string, ClientObservation> {
  const winners = new Map<string, ClientObservation>();
  for (const obs of observations) {
    const mac = obs.mac.toUpperCase();
    const prev = winners.get(mac);
    if (!prev) {
      winners.set(mac, obs);
      continue;
    }
    // Priority 1: Live Wi-Fi association beats wired FDB/ARP echo from upstream Gateway
    if (obs.isWifiAssociated !== prev.isWifiAssociated) {
      if (obs.isWifiAssociated) winners.set(mac, obs);
      continue;
    }
    // Priority 2: Both Wi-Fi associated -> stronger signalDbm wins
    if (obs.isWifiAssociated && prev.isWifiAssociated) {
      const obsSig = obs.signalDbm ?? -95;
      const prevSig = prev.signalDbm ?? -95;
      if (obsSig > prevSig + 3) {
        winners.set(mac, obs);
      } else if (Math.abs(obsSig - prevSig) <= 3 && !obs.isGateway && prev.isGateway) {
        winners.set(mac, obs);
      }
      continue;
    }
    // Priority 3: Both non-Wi-Fi -> edge port on non-Gateway beacon beats Gateway uplink trunk
    if (!obs.isGateway && prev.isGateway && obs.portLabel) {
      winners.set(mac, obs);
    }
  }
  return winners;
}

/**
 * A node's own access-point interfaces and the scope for resolving its clients from its
 * neighbour/FDB tables. Its client-mode (sta) uplink and its WAN-zone / default-route interfaces
 * are upstream, so the network it joins as a client (the main router, DNS servers on it) is never
 * listed as that node's devices. Hardware: a Monitored AP with a Wi-Fi uplink listed 192.168.0.x
 * hosts as its clients, appearing and vanishing as their neighbour entries aged.
 */
export function nodeClientScope(input: {
  devStatus: Record<string, DeviceStatus> | null;
  wifiStatus: Record<string, WirelessRadio> | null;
  ifaceDump: { interface?: InterfaceStatus[] } | null;
}): { apIfaces: { ifname: string; band: Band }[]; scope: TopologyScope } {
  const apIfaces: { ifname: string; band: Band }[] = [];
  const linkIfaces: string[] = [];
  const staIfaces: string[] = [];
  for (const radio of Object.values(input.wifiStatus ?? {})) {
    const b = String(radio?.config?.band || '');
    const band: Band = b.includes('6') ? '6' : b.includes('5') ? '5' : '24';
    for (const iface of radio?.interfaces ?? []) {
      const ifname = String(iface?.ifname || iface?.config?.ifname || '');
      if (!ifname) continue;
      const mode = iface?.config?.mode || 'ap';
      if (mode === 'ap' && isRouterLink(iface?.section)) linkIfaces.push(ifname); // other routers, not devices
      else if (mode === 'ap') apIfaces.push({ ifname, band });
      else if (mode === 'sta') staIfaces.push(ifname);
    }
  }
  const scope = buildTopologyScope({
    devStatus: input.devStatus,
    ifaceDump: input.ifaceDump,
    firewallValues: null,
    staIfaces,
    wifiIfaces: [...apIfaces.map((w) => w.ifname), ...linkIfaces]
  });
  return { apIfaces, scope };
}

const rateHistory = new Map<string, ByteRateSample>();
/** Last rates shown per `rateHistory` key: an AP whose answer is reused has no new byte counters. */
const lastRates = new Map<string, { downMbps: number | null; upMbps: number | null }>();
/** Last good answer per signed-in AP (`beaconMaxAgeMs`). */
const nodeAnswers = new Map<string, { at: number; record: FleetBeaconNode; obs: ClientObservation[] }>();

export function resetFleetRateHistory() {
  rateHistory.clear();
  lastRates.clear();
  nodeAnswers.clear();
}
registerLogoutHook(resetFleetRateHistory);

export interface FleetSnapshotOptions {
  refreshNodes?: boolean;
  nowMs?: number;
  /** Reuse an AP's last answer when it is younger than this (background polls only). Default: always ask. */
  beaconMaxAgeMs?: number;
  /** This router; pass the `sharedReads()` client of the refresh this snapshot belongs to. */
  client?: UbusClient;
}

/** Throws when this router's devices cannot be read: "no devices" would be a wrong answer. */
export async function collectFleetSnapshot(opts?: FleetSnapshotOptions): Promise<FleetSnapshot> {
  const nowMs = opts?.nowMs ?? Date.now();
  const self = opts?.client ?? sharedReads();
  const [
    gwBoard,
    gwDevices,
    gwLanRes,
    gwMeshSt,
    gwNodesRes,
    gwFdbRes,
    gwDevStatus,
    gwWireRes,
    gwNetRes,
    gwIfaceDump
  ] = await Promise.all([
    getBoard(self).catch((): BoardInfo => ({ model: 'Router', hostname: 'Gateway', firmware: '' })),
    loadDevices(self),
    getUciSection('network', 'lan', self).catch((): UciSection => ({})),
    callChecked(MeshStatus, 'flux.mesh', 'status', {}, { retries: 0 }, self).catch(() => null),
    callChecked(MeshNodes, 'flux.mesh', 'nodes', opts?.refreshNodes ? { refresh: true } : {}, { retries: 0 }, self).catch(() => ({ nodes: [] })),
    callChecked(FluxClients, 'flux.clients', 'get', {}, { retries: 0 }, self).catch(() => null),
    callChecked(DeviceStatusMap, 'network.device', 'status', {}, { retries: 0 }, self).catch(() => ({})),
    getUciConfig('wireless', self).catch(noUci),
    getUciConfig('network', self).catch(noUci),
    callChecked(InterfaceDump, 'network.interface', 'dump', {}, { retries: 0 }, self).catch(() => null)
  ]);

  const lanRawIp = optStr(gwLanRes.ipaddr || OPENWRT_LAN_IP).split('/')[0]!; // split() always yields at least one element
  const gwIp = isIpv4(lanRawIp) ? lanRawIp : OPENWRT_LAN_IP;
  const gwName = gwBoard.hostname || 'Gateway';
  noteSelfIp(gwIp);
  if (gwBoard.hostname) noteNodeName(gwIp, gwBoard.hostname);
  const meshRole = String(gwMeshSt?.role || 'standalone');
  const meshMode = String(gwMeshSt?.mode || '');
  const isAgent = meshRole === 'agent';
  const selfLabel = formatSelfRouterLabel(gwName, meshRole);
  const gwProfileRev = String(gwMeshSt?.profile_rev || '');
  const selfAddressing = gwIfaceDump ? parseAddressing(gwIfaceDump) : null;

  // Parse Gateway bridge-vlan & subnet map for VLAN resolution
  const netVals = gwNetRes;
  const bridgeVlans: { device: string; vlan: string; ports: string[] }[] = [];
  const ifaceSubnets: { iface: string; ipaddr: string; netmask: string; vlan?: string }[] = [];
  for (const [id, s] of Object.entries(netVals)) {
    if (s?.['.type'] === 'bridge-vlan' && s.vlan) {
      const ports = Array.isArray(s.ports) ? s.ports.map(String) : (typeof s.ports === 'string' ? s.ports.split(/\s+/) : []);
      bridgeVlans.push({ device: String(s.device || ''), vlan: String(s.vlan), ports });
    } else if (s?.['.type'] === 'interface' && id !== 'loopback' && typeof s.ipaddr === 'string') {
      const ipPart = s.ipaddr.split('/')[0]!; // split always yields >=1 part
      const vlanMatch = String(s.device || id).match(/(?:\.|vlan)(\d{1,4})\b/i);
      if (vlanMatch && isIpv4(ipPart)) {
        ifaceSubnets.push({ iface: id, ipaddr: ipPart, netmask: String(s.netmask || DEFAULT_NETMASK), vlan: vlanMatch[1]! });
      }
    }
  }

  const rawNodes = gwNodesRes.nodes;
  notePairing(rawNodes);
  const ctrlNode = isAgent ? rawNodes.find((n) => n && !n.self && n.role === 'controller' && n.ip) : undefined;
  const ctrlIp = ctrlNode?.ip ? String(ctrlNode.ip) : '';
  const ctrlLabel = ctrlNode ? formatGatewayLabel(ctrlNode.name || ctrlIp) : '';
  if (ctrlNode?.name) noteNodeName(ctrlIp, ctrlNode.name);
  const remoteNodes = rawNodes.filter((n) => n && !n.self && n.role !== 'controller' && n.ip);

  // Classify Gateway bridge ports vs beacons
  const gwFdb = gwFdbRes?.fdb ?? [];
  const gwDevMap: Record<string, DeviceStatus> = gwDevStatus;
  const topoClass = classifyGatewayPortTopology(
    remoteNodes.map((n) => ({
      ip: String(n.ip),
      mac: n.mac ? String(n.mac) : undefined,
      port: String(n.port || ''),
      backhaul: (n.backhaul === 'wireless' ? 'wireless' : 'wired') as 'wireless' | 'wired'
    })),
    gwFdb
  );

  const macPortOnGw = new Map<string, string>();
  for (const f of gwFdb) {
    if (f?.mac && f?.dev && !f.local) macPortOnGw.set(String(f.mac).toUpperCase(), String(f.dev));
  }
  const ctrlNeighborMac = isAgent && ctrlIp
    ? String(
        (gwFdbRes?.neighbors ?? []).find((nb: { ip?: unknown; mac?: unknown } | null) => String(nb?.ip || '') === ctrlIp && nb?.mac && MAC_RE.test(String(nb.mac)))?.mac ||
        ''
      ).toUpperCase()
    : '';
  const ctrlMac = isAgent
    ? (ctrlNode?.mac && MAC_RE.test(String(ctrlNode.mac)) ? String(ctrlNode.mac).toUpperCase() : ctrlNeighborMac)
    : '';
  const ctrlPort = isAgent && ctrlNode
    ? ((ctrlMac ? macPortOnGw.get(ctrlMac) : '') || String(ctrlNode.port || ''))
    : '';

  // Tier 2: Single batched flux.ap RPC per authenticated beacon
  const beacons: FleetBeaconNode[] = [];
  const unauthenticatedIps: string[] = [];
  const allObs: ClientObservation[] = [];

  // Map beacon MACs & IPs so they don't appear as stray client rows in Fleet Devices
  const infrastructureMacs = new Set<string>();
  const infrastructureIps = new Set<string>();
  for (const n of rawNodes) {
    if (n?.mac) infrastructureMacs.add(String(n.mac).toUpperCase());
    if (n?.ip) infrastructureIps.add(String(n.ip).trim());
  }
  if (ctrlMac) infrastructureMacs.add(ctrlMac);
  if (ctrlIp) infrastructureIps.add(ctrlIp);

  // Record Gateway self wireless/edge wired observations first
  const gwWVals = gwWireRes;
  const gwIfaceNetwork: Record<string, string> = {};
  for (const s of Object.values(gwWVals)) {
    if (s?.['.type'] === 'wifi-iface' && s.ssid && s.network) {
      gwIfaceNetwork[String(s.ssid)] = String(Array.isArray(s.network) ? s.network[0] : s.network);
    }
  }

  // On an access point's Wi-Fi, as the roaming service told this router: used where that access point itself says nothing.
  const heardByAps: ClientObservation[] = [];
  // Devices behind an access point's cable, by MAC: the port they are seen on.
  const behindAp = new Map<string, string>();

  for (const d of gwDevices) {
    const mac = d.mac.toUpperCase();
    if (!d.online || infrastructureMacs.has(mac)) continue;
    if (d.viaAp && !isAgent) {
      const node = remoteNodes.find((n) => String(n.ip) === d.viaAp);
      heardByAps.push({
        mac,
        nodeIp: d.viaAp,
        nodeName: String(node?.name || d.viaAp),
        isGateway: false,
        band: d.band,
        signal: d.signal,
        signalDbm: d.signalDbm,
        isWifiAssociated: true,
        vlanId: resolveClientVlanId({ ip: d.ip, bridgeVlans, ifaceSubnets }),
        ip: d.ip,
        name: d.name,
        kind: d.kind
      });
      continue;
    }
    if (isAgent && d.ip && infrastructureIps.has(d.ip.trim())) continue;
    const port = macPortOnGw.get(mac) || '';
    const isWifi = d.band === '24' || d.band === '5' || d.band === '6';
    const isBehindUplink = Boolean(!isWifi && port && topoClass.uplinkPorts.has(port));
    const singleBeaconIp = port && !topoClass.unmanagedSwitchPorts.has(port) ? topoClass.portToBeacons.get(port)?.[0] : '';

    // On an agent AP, strictly isolate visibility: drop upstream Gateway-trunk wired clients completely
    if (isAgent && !isWifi && ctrlPort && port === ctrlPort) {
      continue;
    }
    if (isBehindUplink) behindAp.set(mac, port);
    if (isWifi || !isBehindUplink) {
      const portSpeedRaw = port ? String(gwDevMap[port]?.speed || '') : '';
      const spdMatch = portSpeedRaw.match(/(\d+)/);
      allObs.push({
        mac,
        nodeIp: gwIp,
        nodeName: selfLabel,
        isGateway: !isAgent,
        band: d.band,
        signal: d.signal,
        signalDbm: d.signalDbm,
        ifname: d.ifname,
        portLabel: isWifi ? '' : port,
        linkSpeedMbps: !isWifi && spdMatch ? Number(spdMatch[1]) : null,
        isWifiAssociated: isWifi,
        vlanId: resolveClientVlanId({ ifname: d.ifname, ip: d.ip, port, bridgeVlans, ifaceSubnets }),
        ip: d.ip,
        name: d.name,
        kind: d.kind
      });
    } else if (singleBeaconIp && !getBeaconAuthState(singleBeaconIp).authenticated) {
      // Tier 1 deterministic fallback when exactly 1 wired beacon sits behind that port and isn't signed in
      const bNode = remoteNodes.find((n) => String(n.ip) === singleBeaconIp);
      allObs.push({
        mac,
        nodeIp: singleBeaconIp,
        nodeName: String(bNode?.name || singleBeaconIp),
        isGateway: false,
        band: '?',
        signal: 0,
        portLabel: port,
        isWifiAssociated: false,
        vlanId: resolveClientVlanId({ ip: d.ip, port, bridgeVlans, ifaceSubnets }),
        ip: d.ip,
        name: d.name,
        kind: d.kind
      });
    }
  }

  // Consumer-mesh auto-auth (volatile JS memory Gateway password) before reading per-beacon telemetry.
  // Agents (Adopted / Monitored APs) must stay strictly isolated and never query Gateway or sibling APs.
  const peerTargets = isAgent ? [] : remoteNodes;
  const remoteIps = peerTargets.map((n) => String(n.ip || '').trim()).filter(Boolean);
  if (remoteIps.length) {
    await autoAuthenticateBeacons(remoteIps).catch(() => {});
  }

  const reusedNodes = new Set<string>();
  await Promise.all(
    peerTargets.map(async (n) => {
      const ip = String(n.ip || '').trim();
      const name = String(n.name || ip);
      const mode: 'adopt' | 'monitor' = n.mode === 'monitor' ? 'monitor' : 'adopt';
      const backhaul: 'wired' | 'wireless' = n.backhaul === 'wireless' ? 'wireless' : 'wired';
      const port = String(n.port || (topoClass.portToBeacons.size ? ([...topoClass.portToBeacons.entries()].find(([, ips]) => ips.includes(ip))?.[0] ?? '') : ''));
      const portSpdStr = port ? String(gwDevMap[port]?.speed || '') : '';
      const portSpdMatch = portSpdStr.match(/(\d+)/);
      const linkSpeedMbps = backhaul === 'wired' && portSpdMatch ? Number(portSpdMatch[1]) : null;
      const auth = getBeaconAuthState(ip);

      const nodeRecord: FleetBeaconNode = {
        ip,
        name,
        role: 'agent',
        mode,
        backhaul,
        port,
        linkSpeedMbps,
        signal: n.signal != null && n.signal !== '' ? Number(n.signal) : null,
        profileRev: String(n.profile_rev || ''),
        fluxVersion: String(n.flux_version || ''),
        model: '',
        authenticated: auth.authenticated,
        reachable: n.online !== false,
        clientCount: 0,
        unmanagedSwitchBehind: Boolean(port && topoClass.unmanagedSwitchPorts.has(port))
      };

      if (!auth.authenticated) {
        unauthenticatedIps.push(ip);
        beacons.push(nodeRecord);
        return;
      }

      const last = nodeAnswers.get(ip);
      if (last && opts?.beaconMaxAgeMs && nowMs - last.at < opts.beaconMaxAgeMs && nodeRecord.reachable) {
        // The link facts are this router's own and fresh; what the AP said is a few seconds old.
        beacons.push({ ...nodeRecord, name: last.record.name, model: last.record.model });
        allObs.push(...last.obs);
        reusedNodes.add(ip);
        return;
      }
      nodeAnswers.delete(ip);
      const nodeObs: ClientObservation[] = [];

      try {
        const bClient = getBeaconClient(ip);
        const batchReqs: BatchReq[] = [
          { object: 'system', method: 'board' },
          { object: 'network.device', method: 'status' },
          { object: 'flux.clients', method: 'get' },
          { object: 'luci-rpc', method: 'getHostHints' },
          { object: 'luci-rpc', method: 'getDHCPLeases' },
          ...WIRELESS_STATUS_REQS,
          { object: 'network.interface', method: 'dump' }
        ];
        const batch = await bClient.callBatch(batchReqs, TIMEOUT_MS.nodeBatch);
        // Every read failed: the node is not answering, so do not present "0 clients" as live data.
        if (!batch.length || batch.every((r) => !r?.ok)) throw new Error(tr('fleet.noReplyFromBeacon', 'No reply from beacon'));
        const bBoard = batchReply(batch[0], BoardInfoReply, 'system.board');
        if (bBoard?.model) nodeRecord.model = bBoard.model;
        if (bBoard?.hostname) {
          const liveHost = bBoard.hostname;
          if (liveHost !== name) {
            void bClient.call('flux.mesh', 'status', {}).catch(() => {});
          }
          nodeRecord.name = liveHost;
          noteNodeName(ip, liveHost);
        }

        // A failed or malformed entry reads as "no data from that source", as before.
        const bDevStatus = batchReply(batch[1], DeviceStatusMap, 'network.device.status') ?? {};
        const bKernel = batchReply(batch[2], FluxClients, 'flux.clients.get');
        const bHints = batchReply(batch[3], HostHints, 'luci-rpc.getHostHints') ?? {};
        const bLeases = batchReply(batch[4], DhcpLeases, 'luci-rpc.getDHCPLeases') ?? { dhcp_leases: [], dhcp6_leases: [] };
        const bWifiStatus = pickWirelessStatus(batch.slice(5, 7));
        const bIfaceDump = batchReply(batch[7], InterfaceDump, 'network.interface.dump');
        const { apIfaces: wifiIfaces, scope: nodeScope } = nodeClientScope({ devStatus: bDevStatus, wifiStatus: bWifiStatus, ifaceDump: bIfaceDump });

        // Determine AP's uplink bridge port towards Gateway MAC/IP so we exclude trunk traffic
        const gwMacCandidates = new Set<string>(
          Object.values(gwDevMap).map((d) => String(d?.macaddr || '').toUpperCase()).filter((m) => MAC_RE.test(m))
        );
        for (const nb of bKernel?.neighbors ?? []) {
          const nbIp = String(nb?.ip || '').trim();
          const nbMac = String(nb?.mac || '').toUpperCase();
          if (nbIp && MAC_RE.test(nbMac) && (nbIp === gwIp || infrastructureIps.has(nbIp))) {
            gwMacCandidates.add(nbMac);
          }
        }
        const apUplinkPorts = new Set<string>(['eth0', 'wan']);
        const apFdbByMac = new Map<string, string>();
        for (const f of bKernel?.fdb ?? []) {
          if (!f?.mac || !f?.dev || f.local) continue;
          const m = String(f.mac).toUpperCase();
          apFdbByMac.set(m, String(f.dev));
          if (gwMacCandidates.has(m)) apUplinkPorts.add(String(f.dev));
        }

        // Inspect hostapd clients on the beacon's access points for signal & byte counters
        const assoc: Record<string, { band: Band; signal: number; signalDbm?: number | undefined; ifname: string; rxBytes?: number | undefined; txBytes?: number | undefined }> = {};
        if (wifiIfaces.length) {
          const hBatch = await bClient.callBatch(
            wifiIfaces.map((w) => ({ object: `hostapd.${w.ifname}`, method: 'get_clients' })),
            TIMEOUT_MS.hostapdClients
          ).catch(() => []);
          wifiIfaces.forEach((wf, idx) => {
            const res = batchReply(hBatch[idx], HostapdClients, 'hostapd.get_clients');
            for (const [mKey, cVal] of Object.entries(res?.clients ?? {})) {
              if (cVal.assoc === false) continue;
              const macU = mKey.toUpperCase();
              const dbm = cVal?.signal != null ? Number(cVal.signal) : undefined;
              assoc[macU] = {
                band: wf.band,
                signal: dbm != null ? (dbm >= -55 ? 4 : dbm >= -66 ? 3 : dbm >= -77 ? 2 : 1) : 3,
                signalDbm: dbm,
                ifname: wf.ifname,
                rxBytes: cVal?.bytes?.rx != null ? Number(cVal.bytes.rx) : undefined,
                txBytes: cVal?.bytes?.tx != null ? Number(cVal.bytes.tx) : undefined
              };
            }
          });
        }

        const resolvedBeaconClients = resolveClients({
          hints: bHints,
          leases: bLeases,
          assoc,
          wifiOk: wifiIfaces.length > 0,
          arp: [],
          arpOk: false,
          kernelClients: bKernel,
          localDomain: 'lan',
          scope: nodeScope
        });

        // An access-point node usually knows no IP for its Wi-Fi clients (DHCP and ARP live on the
        // Gateway), and resolveClients drops IP-less entries. Keep every associated client so it is
        // attributed to this AP; the Gateway's own row supplies the IP. (Hardware: a laptop on the
        // Adopted AP's 5 GHz showed as "Gateway · Wired" before this.)
        const resolvedMacs = new Set(resolvedBeaconClients.map((c) => c.mac.toUpperCase()));
        const ipLessWifi: Client[] = Object.entries(assoc)
          .filter(([m]) => !resolvedMacs.has(m))
          .map(([m, a]) => ({ id: m.replace(/:/g, ''), name: '', mac: m, ip: '', kind: 'd-generic', band: a.band, signal: a.signal }));

        for (const c of [...resolvedBeaconClients, ...ipLessWifi]) {
          const macU = c.mac.toUpperCase();
          if (infrastructureMacs.has(macU)) continue;
          if (c.ip && (c.ip === gwIp || infrastructureIps.has(c.ip.trim()))) continue;
          const a = assoc[macU];
          const isWifi = Boolean(a);
          const edgePort = !isWifi ? (apFdbByMac.get(macU) || '') : '';
          // Skip upstream trunk echoes on wired ports belonging to Gateway uplink
          if (!isWifi && edgePort && apUplinkPorts.has(edgePort)) continue;

          const portSpdRaw = edgePort ? String(bDevStatus?.[edgePort]?.speed || '') : '';
          const pMatch = portSpdRaw.match(/(\d+)/);
          nodeObs.push({
            mac: macU,
            nodeIp: ip,
            nodeName: nodeRecord.name,
            isGateway: false,
            band: a ? a.band : c.band,
            signal: a ? a.signal : c.signal,
            signalDbm: a?.signalDbm ?? c.signalDbm,
            ifname: a?.ifname ?? c.ifname,
            portLabel: edgePort,
            linkSpeedMbps: !isWifi && pMatch ? Number(pMatch[1]) : null,
            rxBytes: a?.rxBytes ?? null,
            txBytes: a?.txBytes ?? null,
            isWifiAssociated: isWifi,
            vlanId: resolveClientVlanId({ ifname: a?.ifname ?? c.ifname, ip: c.ip, port: edgePort, bridgeVlans, ifaceSubnets }),
            ip: c.ip,
            name: c.name,
            kind: c.kind
          });
        }
        nodeAnswers.set(ip, { at: nowMs, record: nodeRecord, obs: nodeObs });
      } catch {
        nodeRecord.reachable = false;
      }

      allObs.push(...nodeObs);
      beacons.push(nodeRecord);
    })
  );

  // An access point's own answer has more (traffic, interface), so what was only heard fills the gaps.
  const answeredFor = new Set(allObs.filter((o) => o.isWifiAssociated).map((o) => o.mac.toUpperCase()));
  allObs.push(...heardByAps.filter((o) => !answeredFor.has(o.mac)));

  // Nobody to say how a device is connected behind an access point that gave no answer: "Unknown", never "Wired".
  const answered = new Set(beacons.filter((b) => b.authenticated && b.reachable).map((b) => b.ip));
  const linkUnknown = (mac: string): boolean =>
    (topoClass.portToBeacons.get(behindAp.get(mac) ?? '') ?? []).some((ip) => !answered.has(ip));

  // Dedupe roamed devices & assign final per-beacon counts
  const winners = dedupeRoamingClients(allObs);
  const countByNodeIp = new Map<string, number>();
  for (const w of winners.values()) {
    countByNodeIp.set(w.nodeIp, (countByNodeIp.get(w.nodeIp) ?? 0) + 1);
  }
  for (const b of beacons) {
    b.clientCount = countByNodeIp.get(b.ip) ?? 0;
  }

  const controlTargetOf = (deviceIp: string, apIp: string): ControlTarget =>
    resolveControlTarget({ deviceIp, apIp, selfIp: gwIp, isAgent, controllerIp: ctrlIp, self: selfAddressing });

  const rateOf = (w: ClientObservation, mac: string): { downMbps: number | null; upMbps: number | null } => {
    const key = `${w.nodeIp}|${mac}`;
    if (reusedNodes.has(w.nodeIp)) return lastRates.get(key) ?? { downMbps: null, upMbps: null };
    const { nextSample, ...rate } = computeByteRateMbps(rateHistory.get(key), w.rxBytes, w.txBytes, nowMs);
    if (nextSample) rateHistory.set(key, nextSample);
    lastRates.set(key, rate);
    return rate;
  };

  // Merge Fleet attributes onto Gateway's canonical DeviceRow list (preserving static/parental/bw/blocked fields)
  const deviceByMac = new Map<string, FleetDeviceRow>();
  for (const row of gwDevices) {
    const macU = row.mac.toUpperCase();
    // A mesh router is not a device, but one blocked before it joined keeps its row: the block still applies.
    if (infrastructureMacs.has(macU) && !row.blocked) continue;
    if (isAgent && row.ip && infrastructureIps.has(row.ip.trim())) continue;
    const w = winners.get(macU);
    if (isAgent && row.online && !w) continue;
    const rate = w ? rateOf(w, macU) : { downMbps: null, upMbps: null };

    // Online if the Gateway or any signed-in node sees it: a device that moved from Gateway Wi-Fi to a
    // router-mode Monitored AP is invisible to the Gateway but still connected.
    const online = row.online || Boolean(w);
    const apIp = online ? (w?.nodeIp || gwIp) : 'offline';
    deviceByMac.set(macU, {
      ...row,
      online,
      ip: w?.ip || row.ip,
      band: w?.band ?? (linkUnknown(macU) ? '?' : row.band),
      signal: w?.signal ?? (linkUnknown(macU) ? 0 : row.signal),
      signalDbm: w?.signalDbm ?? row.signalDbm,
      ifname: w?.ifname ?? row.ifname,
      apIp,
      apName: online ? (w?.nodeName || selfLabel) : 'Offline',
      vlanId: w?.vlanId || '—',
      portLabel: w?.portLabel || '',
      linkSpeedMbps: w?.linkSpeedMbps ?? null,
      downMbps: rate.downMbps,
      upMbps: rate.upMbps,
      rxBytes: w?.rxBytes ?? null,
      txBytes: w?.txBytes ?? null,
      controlAt: controlTargetOf(w?.ip || row.ip, apIp)
    });
  }

  // Ensure any client discovered solely via signed-in Beacon appears in Fleet Devices even if Gateway missed ARP
  for (const [macU, w] of winners.entries()) {
    if (deviceByMac.has(macU)) continue;
    const rate = rateOf(w, macU);

    deviceByMac.set(macU, {
      mac: macU,
      name: w.name || w.ip || macU,
      ip: w.ip || '',
      online: true,
      band: w.band,
      signal: w.signal,
      signalDbm: w.signalDbm,
      ifname: w.ifname,
      kind: w.kind || 'd-generic',
      reservedIp: null,
      reserveId: null,
      draftIp: w.ip || '',
      blocked: false,
      blockId: null,
      apIp: w.nodeIp,
      apName: w.nodeName,
      vlanId: w.vlanId || '—',
      portLabel: w.portLabel || '',
      linkSpeedMbps: w.linkSpeedMbps ?? null,
      downMbps: rate.downMbps,
      upMbps: rate.upMbps,
      rxBytes: w.rxBytes ?? null,
      txBytes: w.txBytes ?? null,
      controlAt: controlTargetOf(w.ip || '', w.nodeIp)
    });
  }

  return {
    gatewayIp: gwIp,
    gatewayName: gwName,
    selfLabel,
    gatewayModel: gwBoard.model,
    gatewayProfileRev: gwProfileRev,
    meshRole,
    meshMode,
    controllerIp: ctrlIp,
    controllerLabel: ctrlLabel,
    beacons: beacons.sort((a, b) => a.name.localeCompare(b.name)),
    devices: [...deviceByMac.values()].sort(
      (a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)
    ),
    hasUnauthenticatedBeacons: unauthenticatedIps.length > 0,
    unauthenticatedIps,
    collectedAt: nowMs
  };
}

/**
 * Fetch only the clients directly served by a specific remote beacon (Beacons -> Manage -> Clients),
 * stripping Gateway / sibling beacon infrastructure entries and wired upstream trunk echoes.
 */
export async function fetchIsolatedBeaconClients(
  bClient: UbusClient,
  opts?: { gatewayIp?: string; excludeIps?: string[]; excludeMacs?: string[] }
): Promise<Client[]> {
  const [gwDevRes, localNodesRes, gwHints, gwDhcp, batch] = await Promise.all([
    callChecked(DeviceStatusMap, 'network.device', 'status', {}, { retries: 0 }).catch(() => ({})),
    callChecked(MeshNodes, 'flux.mesh', 'nodes', {}, { retries: 0 }).catch(() => ({ nodes: [] })),
    callChecked(HostHints, 'luci-rpc', 'getHostHints', {}, { retries: 0 }).catch(() => null),
    getUciConfig('dhcp').catch(() => null),
    bClient.callBatch(
      [
        { object: 'network.device', method: 'status' },
        { object: 'flux.clients', method: 'get' },
        { object: 'luci-rpc', method: 'getHostHints' },
        { object: 'luci-rpc', method: 'getDHCPLeases' },
        { object: 'uci', method: 'get', params: { config: 'network', section: 'lan' } },
        ...WIRELESS_STATUS_REQS,
        { object: 'network.interface', method: 'dump' }
      ],
      TIMEOUT_MS.nodeBatch
    )
  ]);

  // A failed or malformed entry reads as "no data from that source", as before.
  const bDevStatus = batchReply(batch[0], DeviceStatusMap, 'network.device.status') ?? {};
  const bKernel = batchReply(batch[1], FluxClients, 'flux.clients.get');
  const bHints = batchReply(batch[2], HostHints, 'luci-rpc.getHostHints') ?? {};
  const bLeases = batchReply(batch[3], DhcpLeases, 'luci-rpc.getDHCPLeases') ?? { dhcp_leases: [], dhcp6_leases: [] };
  const bWifiStatus = pickWirelessStatus(batch.slice(5, 7));
  const bIfaceDump = batchReply(batch[7], InterfaceDump, 'network.interface.dump');
  const { apIfaces: wifiIfaces, scope: nodeScope } = nodeClientScope({ devStatus: bDevStatus, wifiStatus: bWifiStatus, ifaceDump: bIfaceDump });
  const bLanGw = optStr(batchReply(batch[4], UciSectionReply, 'uci.get')?.values.gateway || '').trim();
  const gwIp = (opts?.gatewayIp || bLanGw || '').trim();

  const excludeMacs = new Set<string>(
    (opts?.excludeMacs ?? []).map((m) => String(m).trim().toUpperCase()).filter((m) => MAC_RE.test(m))
  );
  const excludeIps = new Set<string>((opts?.excludeIps ?? []).map((ip) => String(ip).trim()).filter(Boolean));
  if (gwIp) excludeIps.add(gwIp);

  for (const n of localNodesRes?.nodes ?? []) {
    if (n?.mac && MAC_RE.test(String(n.mac))) excludeMacs.add(String(n.mac).toUpperCase());
    if (n?.ip) excludeIps.add(String(n.ip).trim());
  }

  const gwMacCandidates = new Set<string>(
    Object.values(gwDevRes ?? {}).map((d) => String(d?.macaddr || '').toUpperCase()).filter((m) => MAC_RE.test(m))
  );
  for (const nb of bKernel?.neighbors ?? []) {
    const nbIp = String(nb?.ip || '').trim();
    const nbMac = String(nb?.mac || '').toUpperCase();
    if (nbIp && MAC_RE.test(nbMac) && excludeIps.has(nbIp)) {
      gwMacCandidates.add(nbMac);
      excludeMacs.add(nbMac);
    }
  }

  const apUplinkPorts = new Set<string>(['eth0', 'wan']);
  const apFdbByMac = new Map<string, string>();
  for (const f of bKernel?.fdb ?? []) {
    if (!f?.mac || !f?.dev || f.local) continue;
    const m = String(f.mac).toUpperCase();
    apFdbByMac.set(m, String(f.dev));
    if (gwMacCandidates.has(m)) apUplinkPorts.add(String(f.dev));
  }

  const assoc: Record<string, { band: Band; signal: number; signalDbm?: number | undefined; ifname: string }> = {};
  if (wifiIfaces.length) {
    const hBatch = await bClient.callBatch(
      wifiIfaces.map((w) => ({ object: `hostapd.${w.ifname}`, method: 'get_clients' })),
      TIMEOUT_MS.hostapdClients
    ).catch(() => []);
    wifiIfaces.forEach((wf, idx) => {
      const res = batchReply(hBatch[idx], HostapdClients, 'hostapd.get_clients');
      for (const [mKey, cVal] of Object.entries(res?.clients ?? {})) {
        if (cVal.assoc === false) continue;
        const macU = mKey.toUpperCase();
        const dbm = cVal?.signal != null ? Number(cVal.signal) : undefined;
        assoc[macU] = {
          band: wf.band,
          signal: dbm != null ? (dbm >= -55 ? 4 : dbm >= -66 ? 3 : dbm >= -77 ? 2 : 1) : 3,
          signalDbm: dbm,
          ifname: wf.ifname
        };
      }
    });
  }

  const rawClients = resolveClients({
    hints: bHints,
    leases: bLeases,
    assoc,
    wifiOk: wifiIfaces.length > 0,
    arp: [],
    arpOk: false,
    kernelClients: bKernel,
    localDomain: 'lan',
    scope: nodeScope,
    // An access point often knows no address of its own Wi-Fi devices: the Gateway hands them out (HW-105).
    includeUnaddressedWifi: true
  });

  // Name and address as this router knows them, like the Devices page.
  const savedNames = savedDeviceNames(gwDhcp);
  const gwDomain = extractDnsmasqDomain(gwDhcp);
  const known = new Map(Object.entries(gwHints ?? {}).map(([m, h]) => [m.toUpperCase(), h]));
  const named = rawClients.map((c) => {
    const macU = c.mac.toUpperCase();
    const h = known.get(macU);
    const ip = c.ip || h?.ipaddrs?.find(isIpv4) || '';
    const ownName = c.name && c.name !== c.mac && c.name !== c.ip ? c.name : '';
    return { ...c, ip, name: savedNames.get(macU) || ownName || stripLocalDomain(h?.name ?? '', gwDomain) || ip || c.mac };
  });

  return named.filter((c) => {
    const macU = c.mac.toUpperCase();
    if (excludeMacs.has(macU)) return false;
    if (c.ip && excludeIps.has(c.ip.trim())) return false;
    const isWifi = Boolean(assoc[macU]);
    if (isWifi) return true;
    const edgePort = apFdbByMac.get(macU) || '';
    if (edgePort && apUplinkPorts.has(edgePort)) return false;
    return true;
  });
}

export function exportFleetDevicesCsv(rows: FleetDeviceRow[]): string {
  const header = ['Name', 'MAC', 'IP', 'AP / Node', 'VLAN', 'Connection', 'Signal / Port', 'Down Mbps', 'Up Mbps', 'Online', 'Blocked', 'Static IP'];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.name,
        r.mac,
        r.ip || '',
        r.apName,
        r.vlanId,
        r.band === 'wired' ? 'Wired' : r.band === '?' ? 'Unknown' : `${r.band} GHz`,
        r.portLabel || (r.signalDbm != null ? `${r.signalDbm} dBm` : ''),
        r.downMbps != null ? r.downMbps.toFixed(2) : '',
        r.upMbps != null ? r.upMbps.toFixed(2) : '',
        r.online ? 'online' : 'offline',
        r.blocked ? 'yes' : 'no',
        r.reservedIp || ''
      ].map(csvCell).join(',')
    );
  }
  return lines.join('\n');
}

export function exportFleetDevicesJson(rows: FleetDeviceRow[]): string {
  return JSON.stringify(rows, null, 2);
}

/** Which kind of router a device hangs off: Gateway, Adopted AP, Monitored AP, or nowhere (offline). */
export type NodeKind = 'gw' | 'adopt' | 'mon' | 'off';

/** Kind from a mesh role + mode. Controller/standalone/"gateway" = Gateway; an agent is Adopted or Monitored. */
export function nodeKindOf(role?: string, mode?: string): NodeKind {
  if (role === 'monitor' || ((role === 'agent' || role === 'adopt') && mode === 'monitor')) return 'mon';
  if (role === 'agent' || role === 'adopt') return 'adopt';
  return 'gw';
}

/** The one badge style for a router's kind, used on every page (app.css `.node-badge`). */
export function nodeBadge(kind: NodeKind): string {
  return `node-badge node-${kind}`;
}

/** Badge class for the router at `ip`, seen from this router (`self`). */
export function apRoleClass(
  beacons: Pick<FleetBeaconNode, 'ip' | 'mode'>[],
  ip?: string | null,
  self?: { ip?: string; role?: string; mode?: string; controllerIp?: string }
): string {
  if (!ip || ip === 'offline') return nodeBadge('off');
  if (self?.controllerIp && ip === self.controllerIp) return nodeBadge('gw');
  if (self?.ip && ip === self.ip && self.role === 'agent') return nodeBadge(nodeKindOf('agent', self.mode));
  const b = beacons.find((x) => x.ip === ip);
  return nodeBadge(b ? nodeKindOf('agent', b.mode) : 'gw');
}

export { getWan, loadBlockedByMac, formatBytes };
