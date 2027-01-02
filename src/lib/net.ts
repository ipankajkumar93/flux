// Network data layer: fetch from ubus/luci-rpc and normalize into UI shapes.
// Field shapes follow OpenWrt 25.12+; adjust if your build differs.
import { tr } from './i18n';
import { DEFAULT_NETMASK, EXAMPLE, TIMEOUT_MS } from './defaults';
import { defaultUbusClient, type BatchReq, type BatchResult, type UbusClient } from './ubus';
import * as v from 'valibot';
import {
  BoardInfo as BoardInfoReply,
  DeviceStatus,
  DeviceStatusMap,
  DhcpLeases,
  FileReadReply,
  FluxClients,
  HostapdClients,
  HostHints,
  InterfaceDump,
  IwinfoAssoclist,
  LogRead,
  MonitorThermal,
  SystemInfo,
  UciConfigReply,
  WirelessStatus,
  callChecked,
  getUciConfig,
  batchReply,
  parseReply,
  readFileText,
  uciStr,
  type InterfaceStatus,
  type ThermalSensor,
  type UciSection,
  type WirelessRadio
} from './schemas';
import { MOCK_ENABLED } from './mockUbus';
import { isRouterLink } from './routerLinks';
import { formatDhcpPoolRange, formatSubnetRange, isIpv4, maskToPrefix, prefixToMask } from './validate';
import {
  type DeviceKind,
  type Band,
  type Client,
  type ArpEntry,
  type WirelessAssocEntry,
  MAC_RE,
  bandFromFreq,
  parseArpTable,
  buildTopologyScope,
  resolveClients
} from './clients';

export type { DeviceKind, Band, Client };

export interface BoardInfo { model: string; hostname: string; firmware: string; target?: string; }
export interface SysInfo {
  uptimeSec: number;
  cpuUsedPct: number | null;
  memUsedPct: number;
  load1?: number | undefined;
  storageTotalKb: number | null;
  storageUsedKb: number | null;
  storageFreeKb: number | null;
  storageUsedPct: number | null;
  /** /tmp tmpfs (RAM disk) from `system info`.tmp (KiB); absent on builds that do not report it. */
  tmpTotalKb?: number | null | undefined;
  tmpUsedKb?: number | null | undefined;
  tmpUsedPct?: number | null | undefined;
  /**
   * Router wall clock minus browser epoch, in seconds. procd's `system info`.localtime is
   * epoch + the router's UTC offset, so (Date.now()/1000 + this) formatted as UTC is the router's
   * local time. Null when `localtime` is missing.
   */
  routerClockOffsetSec?: number | null;
}
export interface WanStatus {
  up: boolean; proto: string; device: string;
  ipv4: string | null; ipv4Mask?: number | undefined; gateway: string | null; dns: string[]; uptimeSec: number;
  /** netifd interface carrying the default route ('lan' on an access point). */
  iface?: string | undefined;
  /** Device whose cable/radio link carries it (`eth1`, not the `pppoe-wan` it creates); '' when unknown. */
  linkDevice?: string | undefined;
}

/** Carrier-grade NAT space (RFC 6598), as opposed to ordinary private (RFC 1918) addresses. */
export function isCgnatIp(ip: string | null | undefined): boolean {
  const m = String(ip || '').match(/^(\d+)\.(\d+)\./); // both capture groups are mandatory
  return Boolean(m && +m[1]! === 100 && +m[2]! >= 64 && +m[2]! <= 127);
}
export interface NetworkRangeSummary {
  ip: string;
  prefix: number;
  subnetRange: string;
  dhcpRange: string;
}
export interface PortStatus {
  name: string;
  up: boolean;
  speedMbps: number | null;
  mac: string;
  learnedMacs: string[];
  rxBytes: number;
  txBytes: number;
}
export interface HardwareTelemetry {
  ports: PortStatus[];
  conntrackCount: number | null;
  conntrackMax: number | null;
  tempC: number | null;
}

const num = (x: unknown): number => (typeof x === 'number' ? x : 0);

export async function getBoard(client: UbusClient = defaultUbusClient): Promise<BoardInfo> {
  const b = await callChecked(BoardInfoReply, 'system', 'board', {}, {}, client);
  const rel = b.release;
  const firmware =
    rel.description ||
    [rel.distribution, rel.version].filter(Boolean).join(' ') ||
    b.kernel || 'OpenWrt';
  return {
    model: b.model || b.board_name || 'Router',
    hostname: b.hostname || 'openwrt',
    firmware,
    target: rel.target || ''
  };
}

export async function getSysInfo(client: UbusClient = defaultUbusClient): Promise<SysInfo> {
  const [s, cpuUsedPct] = await Promise.all([
    callChecked(SystemInfo, 'system', 'info', {}, {}, client),
    client.targetIp ? Promise.resolve(null) : getCpuUsedPct()
  ]);
  const mem = s.memory;
  const total = num(mem.total);
  const avail = num(mem.available ?? mem.free);
  const memUsedPct = total ? Math.round(((total - avail) / total) * 100) : 0;
  const load1 = typeof s.load[0] === 'number' ? +(s.load[0] / 65536).toFixed(2) : undefined;
  const root = s.root;
  const storageTotalKb = typeof root.total === 'number' && root.total > 0 ? root.total : null;
  const storageFreeKb = storageTotalKb != null
    ? num(root.avail ?? root.free ?? 0)
    : null;
  const storageUsedKb = storageTotalKb != null
    ? (typeof root.used === 'number' ? root.used : Math.max(0, storageTotalKb - (storageFreeKb ?? 0)))
    : null;
  const storageUsedPct = storageTotalKb && storageUsedKb != null
    ? Math.min(100, Math.max(0, Math.round((storageUsedKb / storageTotalKb) * 100)))
    : null;
  const tmp = s.tmp;
  const tmpTotalKb = typeof tmp.total === 'number' && tmp.total > 0 ? tmp.total : null;
  const tmpUsedKb = tmpTotalKb != null
    ? (typeof tmp.used === 'number' ? tmp.used : Math.max(0, tmpTotalKb - num(tmp.avail ?? tmp.free ?? 0)))
    : null;
  const tmpUsedPct = tmpTotalKb && tmpUsedKb != null
    ? Math.min(100, Math.max(0, Math.round((tmpUsedKb / tmpTotalKb) * 100)))
    : null;
  const routerClockOffsetSec = typeof s.localtime === 'number' && s.localtime > 0
    ? s.localtime - Math.floor(Date.now() / 1000)
    : null;

  return {
    uptimeSec: num(s.uptime),
    cpuUsedPct,
    memUsedPct,
    load1,
    storageTotalKb,
    storageUsedKb,
    storageFreeKb,
    storageUsedPct,
    tmpTotalKb,
    tmpUsedKb,
    tmpUsedPct,
    routerClockOffsetSec
  };
}

type CpuSample = { busy: number; total: number };
let prevCpu: CpuSample | null = null;

async function readCpuSample(): Promise<CpuSample | null> {
  try {
    const data = await readFileText('/proc/stat');
    const cpuLine = data.split('\n').find((line: string) => line.startsWith('cpu '));
    if (!cpuLine) return null;
    const times = cpuLine.trim().split(/\s+/).slice(1, 9).map(Number);
    const total = times.reduce((sum: number, t: number) => sum + t, 0);
    const t3 = times[3];
    if (t3 === undefined) return null; // truncated cpu line
    const idle = t3 + (times[4] ?? 0);
    return { busy: total - idle, total };
  } catch {
    return null;
  }
}

async function getCpuUsedPct(): Promise<number | null> {
  let prev = prevCpu;
  let cur = await readCpuSample();
  if (!cur) return null;
  if (!prev) {
    prev = cur;
    await new Promise((r) => setTimeout(r, 350));
    cur = await readCpuSample();
  }
  prevCpu = cur;
  if (!cur || !prev || cur.total <= prev.total) return null;
  const pct = ((cur.busy - prev.busy) / (cur.total - prev.total)) * 100;
  return Math.round(Math.min(100, Math.max(0, pct)));
}

/** RFC1918 or CGNAT (100.64/10) address → the router sits behind another NAT. */
export function isPrivateIp(ip: string | null | undefined): boolean {
  if (!ip) return false;
  const m = ip.match(/^(\d+)\.(\d+)\./);
  if (!m) return false;
  const a = +m[1]!, b = +m[2]!; // both capture groups are mandatory
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

let publicIpCache: { ip: string | null; at: number } | null = null;

/** Last explicitly looked-up public IP (no network request). */
export function cachedPublicIp(): string | null {
  return publicIpCache && Date.now() - publicIpCache.at < 600_000 ? publicIpCache.ip : null;
}

/**
 * Ask a third-party service (api.ipify.org) for this network's public IP. This sends a request
 * from the browser to the internet, so only call it from an explicit user action (AGENTS.md §5).
 */
export async function getPublicIp(): Promise<string | null> {
  if (publicIpCache && Date.now() - publicIpCache.at < 600_000) return publicIpCache.ip;
  if (MOCK_ENABLED) {
    publicIpCache = { ip: EXAMPLE.publicIp, at: Date.now() };
    return EXAMPLE.publicIp;
  }
  let ip: string | null = null;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), TIMEOUT_MS.publicIpLookup);
    const r = await fetch('https://api.ipify.org?format=json', { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(t);
    const j = await r.json();
    if (typeof j?.ip === 'string' && /^[0-9a-f.:]+$/i.test(j.ip)) ip = j.ip;
  } catch { /* offline, blocked, or no CORS */ }
  publicIpCache = { ip, at: Date.now() };
  return ip;
}

export async function getWan(client: UbusClient = defaultUbusClient): Promise<WanStatus> {
  const list = (await callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client)).interface;
  const v4Default = (i: InterfaceStatus) => i.route.some((r) => r.target === '0.0.0.0');
  const anyDefault = (i: InterfaceStatus) => i.route.some((r) => r.target === '0.0.0.0' || r.target === '::');
  const w =
    list.find((i) => !i.dynamic && i.interface !== 'lan' && i.interface !== 'loopback' && v4Default(i)) ||
    list.find((i) => i.up && anyDefault(i)) ||
    list.find((i) => i.interface === 'wan') ||
    list.find(anyDefault) ||
    list.find((i) => i.interface !== 'loopback' && i.up);
  if (!w) return { up: false, proto: '?', device: '', ipv4: null, gateway: null, dns: [], uptimeSec: 0 };
  const firstV4 = w['ipv4-address'][0];
  return {
    iface: String(w.interface || ''),
    up: !!w.up,
    proto: w.proto || '?',
    device: w.l3_device || w.device || '',
    linkDevice: w.device || w.l3_device || '',
    ipv4: firstV4?.address ?? null,
    ipv4Mask: firstV4?.mask != null ? Number(firstV4.mask) : undefined,
    gateway: w.route.find((r) => r.target === '0.0.0.0')?.nexthop ?? null,
    dns: w['dns-server'],
    uptimeSec: num(w.uptime)
  };
}

/** Build a lookup of router IP, CIDR, subnet range, and DHCP pool range keyed by logical interface name. */
export async function loadNetworkRangeMap(client: UbusClient = defaultUbusClient): Promise<Record<string, NetworkRangeSummary>> {
  const [netVals, dhcpVals, dumpRes] = await Promise.all([
    getUciConfig('network', client).catch(() => ({}) as Record<string, UciSection>),
    getUciConfig('dhcp', client).catch(() => ({}) as Record<string, UciSection>),
    callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client).catch(() => null)
  ]);
  const out: Record<string, NetworkRangeSummary> = {};

  for (const [id, s] of Object.entries(netVals)) {
    if (s['.type'] !== 'interface') continue;
    const raw = typeof s.ipaddr === 'string' ? s.ipaddr : '';
    if (!raw) continue;
    const [ip = '', pfx] = raw.split('/');
    if (!isIpv4(ip)) continue;
    const mask = pfx ? prefixToMask(Number(pfx)) : (typeof s.netmask === 'string' ? s.netmask : DEFAULT_NETMASK);
    out[id] = {
      ip,
      prefix: maskToPrefix(mask),
      subnetRange: formatSubnetRange(ip, mask),
      dhcpRange: ''
    };
  }

  for (const iface of dumpRes?.interface ?? []) {
    const name = iface.interface ?? '';
    if (!name || name === 'loopback' || out[name]) continue;
    const v4 = iface['ipv4-address'][0];
    if (v4?.address && isIpv4(v4.address)) {
      const mask = v4.mask ?? 24;
      out[name] = {
        ip: v4.address,
        prefix: mask,
        subnetRange: formatSubnetRange(v4.address, mask),
        dhcpRange: ''
      };
    }
  }

  for (const [id, d] of Object.entries(dhcpVals)) {
    if (d['.type'] !== 'dhcp' || d.ignore === '1' || d.ignore === 1) continue;
    const ifaceName = uciStr(d, 'interface') || id;
    const entry = out[ifaceName];
    if (!entry) continue;
    entry.dhcpRange = formatDhcpPoolRange(entry.ip, entry.prefix, uciStr(d, 'start') || '100', uciStr(d, 'limit') || '150');
  }
  return out;
}

function radioBand(radio: WirelessRadio): Band {
  const cfg = radio.config;
  const b = String(cfg.band ?? '').toLowerCase();
  if (b.includes('6')) return '6';
  if (b.includes('5')) return '5';
  if (b.includes('2')) return '24';
  const hw = String(cfg.hwmode ?? '').toLowerCase();
  if (hw.includes('a')) return '5';
  if (hw.includes('g') || hw.includes('b')) return '24';
  const ch = num(cfg.channel);
  if (ch >= 36) return '5';
  if (ch > 0) return '24';
  return '?';
}
function dbmToBars(dbm: number): number {
  if (dbm >= -55) return 4;
  if (dbm >= -66) return 3;
  if (dbm >= -77) return 2;
  return dbm ? 1 : 0;
}

/** Batch form of `wirelessStatus`: put both requests in a batch, then `pickWirelessStatus` the replies. */
export const WIRELESS_STATUS_REQS: BatchReq[] = [
  { object: 'network.wireless', method: 'status' },
  { object: 'luci-rpc', method: 'getWirelessDevices' }
];
export function pickWirelessStatus(replies: (BatchResult | undefined)[]): Record<string, WirelessRadio> {
  const [native, luci] = replies;
  // A malformed reply reads as "no radios", like a failed one.
  if (native?.ok) return batchReply(native, WirelessStatus, 'network.wireless.status') ?? {};
  return batchReply(luci, WirelessStatus, 'luci-rpc.getWirelessDevices') ?? {};
}

export let wifiDiag = '';
export let wifiAbsent = false;

/**
 * Radio + interface status. On OpenWrt 25.12 netifd's `network.wireless status` rejects any unknown
 * argument (INVALID_ARGUMENT), and calls through /ubus always carry `ubus_rpc_session`, so it fails
 * there every time (verified on 25.12.6); LuCI's `luci-rpc getWirelessDevices` returns the same shape.
 */
export async function wirelessStatus(client: UbusClient = defaultUbusClient): Promise<Record<string, WirelessRadio>> {
  try {
    return await callChecked(WirelessStatus, 'network.wireless', 'status', {}, {}, client);
  } catch (e) {
    try {
      return await callChecked(WirelessStatus, 'luci-rpc', 'getWirelessDevices', {}, {}, client);
    } catch {
      throw e;
    }
  }
}

async function getWirelessAssoc(client: UbusClient = defaultUbusClient): Promise<{
  map: Record<string, WirelessAssocEntry>;
  staIfaces: string[];
  wifiIfaces: string[];
  ok: boolean;
}> {
  const isLocal = !client.targetIp;
  const map: Record<string, WirelessAssocEntry> = {};
  const ifaces: { ifname: string; band: Band }[] = [];
  const staIfaces: string[] = [];
  const wifiIfaces: string[] = [];
  const problems: string[] = [];

  try {
    const status = await wirelessStatus(client);
    const absent = !Object.keys(status).length;
    if (isLocal) wifiAbsent = absent;
    let aps = 0;
    for (const radio of Object.values(status)) {
      const band = radioBand(radio);
      for (const iface of radio.interfaces) {
        const mode = iface.config.mode ?? 'ap';
        const alt = (x: unknown) => (typeof x === 'string' ? x : '');
        const ifname = iface.ifname || alt(iface.config.ifname) || alt(iface.iface);
        if (ifname) wifiIfaces.push(String(ifname));
        if (mode !== 'ap') {
          if (mode === 'sta' && ifname) staIfaces.push(String(ifname));
          continue;
        }
        aps++;
        if (isRouterLink(iface.section)) continue; // other routers, not devices
        if (ifname) ifaces.push({ ifname: String(ifname), band });
      }
    }
    if (!absent && aps === 0) { if (isLocal) wifiDiag = ''; return { map, staIfaces, wifiIfaces, ok: true }; }
    if (!ifaces.length) problems.push('network.wireless reported no radio interfaces');
  } catch (e) {
    problems.push(`network.wireless status: ${(e as Error).message}`);
  }
  if (!ifaces.length) {
    try {
      for (const name of Object.keys(await client.listObjects('hostapd.*'))) {
        const ifn = name.slice('hostapd.'.length);
        ifaces.push({ ifname: ifn, band: '?' });
        wifiIfaces.push(ifn);
      }
    } catch (e) {
      problems.push(`ubus list hostapd.*: ${(e as Error).message}`);
    }
  }

  let answered = 0;
  await Promise.all(ifaces.map(async ({ ifname, band }) => {
    try {
      const raw = await client.call<unknown>('hostapd.' + ifname, 'get_clients');
      if (!raw || typeof (raw as { clients?: unknown }).clients !== 'object') throw new Error(tr('net.noClientsField', 'no clients field'));
      const r = parseReply(HostapdClients, raw, `hostapd.${ifname}.get_clients`);
      const b: Band = band !== '?' ? band : bandFromFreq(num(r.freq));
      for (const [mac, c] of Object.entries(r.clients)) {
        if (c.assoc === false) continue;
        const dbm = c.signal;
        map[mac.toUpperCase()] = { band: b, signal: dbm != null ? dbmToBars(dbm) : 3, signalDbm: dbm, ifname };
      }
      answered++;
      return;
    } catch (e) {
      problems.push(`hostapd.${ifname}: ${(e as Error).message}`);
    }
    try {
      const al = await callChecked(IwinfoAssoclist, 'iwinfo', 'assoclist', { device: ifname }, {}, client);
      for (const r of al.results) {
        if (r.mac) {
          const dbm = num(r.signal);
          map[r.mac.toUpperCase()] = { band, signal: dbmToBars(dbm), signalDbm: dbm || undefined, ifname };
        }
      }
      answered++;
    } catch (e) {
      problems.push(`iwinfo assoclist ${ifname}: ${(e as Error).message}`);
    }
  }));

  const ok = answered > 0;
  if (isLocal) wifiDiag = ok ? '' : (problems[0] ?? 'no wireless interfaces found');
  return { map, staIfaces, wifiIfaces, ok };
}

/** Kick/disconnect a Wi-Fi client via hostapd.<ifname> del_client. */
export async function kickWifiClient(ifname: string, mac: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const m = mac.trim().toUpperCase();
  if (!MAC_RE.test(m)) throw new Error(tr('net.invalidMacAddress', 'Invalid MAC address'));
  // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","hostapd.phy0-ap0","del_client",{"addr":"AA:BB:CC:DD:EE:FF","reason":5,"deauth":true,"ban_time":5000}]}'
  await client.call(`hostapd.${ifname}`, 'del_client', { addr: m, reason: 5, deauth: true, ban_time: 5000 });
}

export interface NeighborRow {
  ip: string;
  mac: string;
  dev: string;
  state: 'reachable' | 'stale' | 'permanent' | 'incomplete' | 'other';
}

/**
 * Live IPv4 neighbour (ARP) table via `flux.clients get` (netlink RTM_GETNEIGH), falling back to
 * `/proc/net/arp` only when the helper is absent. On OpenWrt 25.12 `/proc/net` is a symlink to
 * `self/net`, so rpcd denies `file.read /proc/net/arp` after realpath() (HW-188).
 */
export async function getNeighbors(client: UbusClient = defaultUbusClient): Promise<NeighborRow[]> {
  try {
    const k = await callChecked(FluxClients, 'flux.clients', 'get', {}, {}, client);
    if (k.available) {
      return k.neighbors.map((n) => ({
        ip: n.ip,
        mac: n.mac.toUpperCase(),
        dev: n.dev,
        state: n.nud
      }));
    }
  } catch { /* helper unavailable: fall back below */ }
  const arp = await readFileText('/proc/net/arp', client);
  return parseArpTable(arp).map((a) => ({
    ip: a.ip,
    mac: a.mac.toUpperCase(),
    dev: a.dev,
    state: 'reachable' as const
  }));
}

/** Parse /proc/net/arp so static-IP devices without DHCP leases are still discovered. */
async function readArpTable(client: UbusClient = defaultUbusClient): Promise<{ entries: ArpEntry[]; ok: boolean }> {
  try {
    const data = await readFileText('/proc/net/arp', client);
    return { entries: parseArpTable(data), ok: data.trim().length > 0 };
  } catch {
    return { entries: [], ok: false };
  }
}

export function extractDnsmasqDomain(dhcpValues: Record<string, UciSection> | null): string {
  for (const s of Object.values(dhcpValues ?? {})) {
    if (s['.type'] === 'dnsmasq' && typeof s.domain === 'string' && s.domain.trim()) {
      return s.domain.trim();
    }
  }
  return 'lan';
}

/** Names saved for devices in /etc/config/dhcp, by MAC (`option mac` or `list mac`). */
export function savedDeviceNames(dhcpValues: Record<string, UciSection> | null): Map<string, string> {
  const names = new Map<string, string>();
  for (const s of Object.values(dhcpValues ?? {})) {
    if (s?.['.type'] !== 'host' || typeof s.name !== 'string' || !s.name) continue;
    const macs: unknown[] = Array.isArray(s.mac) ? s.mac : String(s.mac ?? '').split(/\s+/);
    for (const mac of macs) if (mac) names.set(String(mac).toUpperCase(), s.name);
  }
  return names;
}

export async function getClients(
  client: UbusClient = defaultUbusClient,
  opts: { includeUnaddressedWifi?: boolean } = {}
): Promise<Client[]> {
  const reqs: BatchReq[] = [
    { object: 'luci-rpc', method: 'getHostHints' },
    { object: 'luci-rpc', method: 'getDHCPLeases' },
    { object: 'network.device', method: 'status' },
    { object: 'network.interface', method: 'dump' },
    { object: 'flux.clients', method: 'get' }
  ];
  const readOnly = client.isReadOnly();
  if (!readOnly) {
    reqs.push({ object: 'uci', method: 'get', params: { config: 'firewall' } });
    reqs.push({ object: 'uci', method: 'get', params: { config: 'dhcp' } });
  }

  const [batch, wifi] = await Promise.all([
    client.callBatch(reqs).catch(() => reqs.map(() => ({ ok: false as const, error: new Error('fail') }))),
    getWirelessAssoc(client).catch(
      () => ({ map: {} as Record<string, WirelessAssocEntry>, staIfaces: [] as string[], wifiIfaces: [] as string[], ok: false })
    )
  ]);

  // Nothing answered at all: that is an unreadable router, not a router without devices (C-58).
  if (!wifi.ok && batch.every((b) => !b.ok)) throw new Error(tr('net.devicesUnreadable', 'The connected devices could not be read'));

  // A failed or malformed entry degrades to "no data from that source", as before; it never fails the list.
  const part = <S extends v.GenericSchema>(i: number, schema: S): v.InferOutput<S> | null => {
    const b = batch[i];
    if (!b?.ok) return null;
    try {
      return parseReply(schema, b.data, `${reqs[i]?.object}.${reqs[i]?.method}`);
    } catch {
      return null;
    }
  };
  const hints = part(0, HostHints) ?? {};
  const leases = part(1, DhcpLeases) ?? { dhcp_leases: [], dhcp6_leases: [] };
  const devStatus = part(2, DeviceStatusMap);
  const ifaceDump = part(3, InterfaceDump);
  const kernelClients = part(4, FluxClients);
  const firewallValues = readOnly ? null : (part(5, UciConfigReply)?.values ?? null);
  const dhcpValues = readOnly ? null : (part(6, UciConfigReply)?.values ?? null);

  const arp =
    kernelClients?.available && kernelClients.neighbors?.length
      ? { entries: [], ok: false }
      : await readArpTable(client);

  const scope = buildTopologyScope({
    devStatus,
    ifaceDump,
    firewallValues,
    staIfaces: wifi.staIfaces,
    wifiIfaces: wifi.wifiIfaces
  });

  return resolveClients({
    hints,
    leases,
    assoc: wifi.map,
    wifiOk: wifi.ok,
    arp: arp.entries,
    arpOk: arp.ok,
    kernelClients,
    localDomain: extractDnsmasqDomain(dhcpValues),
    scope,
    includeUnaddressedWifi: opts.includeUnaddressedWifi === true,
    savedNames: savedDeviceNames(dhcpValues)
  });
}

/**
 * Is this `network.device status` entry a wired port? Names like eth0/lan1/wan/sfp0 always count;
 * other names (port1, swp1, ...) count when netifd reports a plain network device with a carrier flag
 * and the name is not a known virtual/wireless prefix. (UNVERIFIED on hardware: netifd `type`/`devtype` values.)
 */
export function isPhysicalPortCandidate(name: string, d: Record<string, unknown> | null | undefined): boolean {
  if (/^(eth|lan|wan|sfp)/i.test(name)) return true;
  if (/^(lo$|br-|wlan|phy|ifb|veth|tun|tap|wg|gre|sit|ip6|bond|dummy|teql|pppoe|6in4|vxlan|macvlan|docker)/i.test(name)) return false;
  const kind = String(d?.type ?? '');
  const devtype = String(d?.devtype ?? '');
  if (kind && kind !== 'Network device') return false;
  if (devtype && devtype !== 'dsa' && devtype !== 'ethernet') return false;
  return typeof d?.carrier === 'boolean' && typeof d?.macaddr === 'string';
}

/** Plausible sensor range in millidegrees C (the helper filters too; a reply is not trusted blindly). */
const TEMP_MIN_MILLI = -40_000;
const TEMP_MAX_MILLI = 150_000;

/**
 * Router temperature for the System card: the hottest plausible sensor, in whole °C, or null when
 * the router reports none. Board-agnostic: any number of thermal zones / hwmon chips, in any order.
 */
export function routerTempC(sensors: readonly Pick<ThermalSensor, 'milliC'>[]): number | null {
  let max: number | null = null;
  for (const { milliC } of sensors) {
    if (!Number.isFinite(milliC) || milliC <= TEMP_MIN_MILLI || milliC > TEMP_MAX_MILLI) continue;
    if (max == null || milliC > max) max = milliC;
  }
  return max == null ? null : Math.round(max / 1000);
}

export async function getHardwareTelemetry(client: UbusClient = defaultUbusClient): Promise<HardwareTelemetry> {
  const ports: PortStatus[] = [];
  let conntrackCount: number | null = null;
  let conntrackMax: number | null = null;

  const readFile = (path: string) => callChecked(FileReadReply, 'file', 'read', { path }, {}, client).catch(() => null);
  const [devRes, ctRes, ctMaxRes, tempRes, kernelRes] = await Promise.all([
    // Not swallowed: a failed read must not look like a router with no ports.
    callChecked(DeviceStatusMap, 'network.device', 'status', {}, {}, client),
    readFile('/proc/sys/net/netfilter/nf_conntrack_count'),
    readFile('/proc/sys/net/netfilter/nf_conntrack_max'),
    // Not file.read: rpcd checks the symlink-resolved /sys/devices/... path, so /sys/class/* is always denied.
    callChecked(MonitorThermal, 'flux.monitor', 'thermal', {}, {}, client).catch(() => null),
    callChecked(FluxClients, 'flux.clients', 'get', {}, {}, client).catch(() => null)
  ]);

  const learnedByDev = new Map<string, string[]>();
  for (const f of kernelRes?.fdb ?? []) {
    if (!f?.dev || !f?.mac || f?.local) continue;
    const mac = String(f.mac).trim().toUpperCase();
    if (!MAC_RE.test(mac)) continue;
    const list = learnedByDev.get(String(f.dev)) ?? [];
    if (!list.includes(mac)) list.push(mac);
    learnedByDev.set(String(f.dev), list);
  }

  // Internal DSA CPU conduits (e.g. `eth0` when `lan1..4` / `wan` declare `"conduit": "eth0"`) are not physical ports.
  const conduits = new Set<string>();
  for (const d of Object.values(devRes)) {
    if (d.devtype === 'dsa' && typeof d.conduit === 'string' && d.conduit) conduits.add(d.conduit);
  }

  for (const [name, d] of Object.entries(devRes)) {
    if (!isPhysicalPortCandidate(name, d) || name.includes('.') || conduits.has(name)) continue;
    const m = (d.speed ?? '').match(/(\d+)/);
    const up = typeof d.carrier === 'boolean' ? d.carrier : !!d.up;
    const speedMbps = up && m ? Number(m[1]) : null;
    const mac = d.macaddr && MAC_RE.test(d.macaddr.trim()) ? d.macaddr.trim().toUpperCase() : '';
    const s = d.statistics;
    ports.push({
      name,
      up,
      speedMbps,
      mac,
      learnedMacs: learnedByDev.get(name) ?? [],
      rxBytes: num(s.rx_bytes),
      txBytes: num(s.tx_bytes)
    });
  }
  ports.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  if (ctRes?.data) {
    const n = parseInt(ctRes.data.trim(), 10);
    if (!Number.isNaN(n)) conntrackCount = n;
  }
  if (ctMaxRes?.data) {
    const n = parseInt(ctMaxRes.data.trim(), 10);
    if (!Number.isNaN(n)) conntrackMax = n;
  }
  const tempC = routerTempC(tempRes?.sensors ?? []);

  return { ports, conntrackCount, conntrackMax, tempC };
}

export function formatUptime(sec: number): string {
  if (!sec) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m`;
}

/** Format an Ethernet link speed (Mbps number or driver string like "1000F") as 1GbE, 2.5GbE, 100M, etc. */
export function formatPortSpeed(speed: number | string | null | undefined): string {
  if (speed == null) return '';
  let mbps: number;
  if (typeof speed === 'number') {
    mbps = speed;
  } else {
    const raw = String(speed).trim();
    if (!raw) return '';
    const gMatch = raw.match(/^(\d+(?:\.\d+)?)\s*g(?:be|bps)?$/i);
    if (gMatch) {
      const gbps = Number(gMatch[1]);
      return Number.isFinite(gbps) && gbps > 0 ? `${Number(gbps.toFixed(2))}GbE` : '';
    }
    const mMatch = raw.match(/(\d+)/);
    if (!mMatch) return '';
    mbps = Number(mMatch[1]);
  }
  if (!Number.isFinite(mbps) || mbps <= 0) return '';
  if (mbps >= 1000) return `${Number((mbps / 1000).toFixed(2))}GbE`;
  return `${Math.round(mbps)}M`;
}

export const bandName: Record<Band, string> = { '5': '5 GHz', '24': '2.4 GHz', '6': '6 GHz', wired: 'Wired', '?': 'Unknown' };
/** CSS colours per band (tokens in app.css); usable in style and SVG paint attributes, not on a canvas. */
export const bandStroke: Record<Band, string> = { '5': 'var(--band-5)', '24': 'var(--band-24)', '6': 'var(--band-6)', wired: 'var(--band-wired)', '?': 'var(--band-other)' };
export const bandClass: Record<Band, string> = { '5': 'b5', '24': 'b24', '6': 'b6', wired: 'bwired', '?': 'bunk' };

// ---- Traffic (per-device byte counters from network.device status) ---------
export interface DevStat {
  name: string; up: boolean;
  rxBytes: number; txBytes: number;
}
export async function getDevices(client: UbusClient = defaultUbusClient): Promise<DevStat[]> {
  const st = await callChecked(DeviceStatusMap, 'network.device', 'status', {}, {}, client);
  const out: DevStat[] = [];
  for (const [name, d] of Object.entries(st)) {
    const s = d.statistics;
    out.push({ name, up: !!d.up, rxBytes: num(s.rx_bytes), txBytes: num(s.tx_bytes) });
  }
  return out;
}

/**
 * Byte counters of ONE device (`network.device status {name}` → that device's object). Much
 * cheaper than dumping every device, so it is safe to poll every second for a live graph.
 */
export async function getDeviceCounters(
  name: string,
  client: UbusClient = defaultUbusClient
): Promise<{ rxBytes: number; txBytes: number } | null> {
  if (!name) return null;
  const raw = await client.call<unknown>('network.device', 'status', { name }, { retries: 0, timeoutMs: TIMEOUT_MS.deviceStatus });
  if (!raw || typeof (raw as { statistics?: unknown }).statistics !== 'object') return null;
  const s = parseReply(DeviceStatus, raw, 'network.device.status').statistics;
  return { rxBytes: num(s.rx_bytes), txBytes: num(s.tx_bytes) };
}

export function formatBytes(b: number): string {
  if (b >= 1e12) return (b / 1e12).toFixed(2) + ' TB';
  if (b >= 1e9) return (b / 1e9).toFixed(2) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(1) + ' MB';
  if (b >= 1e3) return (b / 1e3).toFixed(0) + ' KB';
  return b + ' B';
}

// ---- System log (logd ubus) ------------------------------------------------
export interface LogEntry { time: number; priority: number; source: number; msg: string; }

export const LOG_LEVELS = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];

export async function getLog(lines = 200, client: UbusClient = defaultUbusClient): Promise<LogEntry[]> {
  const r = await callChecked(LogRead, 'log', 'read', { lines, stream: false, oneshot: true }, {}, client);
  return r.log.map((e) => ({
    time: num(e.time),
    priority: num(e.priority) & 7,
    source: num(e.source),
    msg: e.msg ?? ''
  }));
}

export function logLevelClass(p: number): string {
  return p <= 3 ? 'lv-err' : p === 4 ? 'lv-warn' : 'lv-info';
}

export function logTimeMs(t: number): number {
  if (t > 1e14) return Math.floor(t / 1000);
  if (t > 1e11) return t;
  return t * 1000;
}
export interface KernelRoute {
  iface: string;
  target: string;
  gateway: string;
  /** Lower wins. Known for the routes of the kernel only. */
  metric?: number;
}

/**
 * /proc/net/route prints addresses in the byte order of the processor: reversed on most routers, as written on
 * big-endian ones (ath79, some MIPS). A netmask tells which: its ones are at the left end only when nothing is reversed.
 */
const isBigEndianTable = (masks: readonly string[]): boolean =>
  masks.some((m) => /^1+0+$/.test((parseInt(m, 16) >>> 0).toString(2).padStart(32, '0')));

const hexIp4 = (hex: string, bigEndian: boolean): string => {
  if (!/^[0-9a-f]{8}$/i.test(hex)) return '';
  const bytes = [0, 2, 4, 6].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (bigEndian ? bytes : bytes.reverse()).join('.');
};

const hexMaskPrefix = (hex: string): number => {
  const n = parseInt(hex, 16) >>> 0;
  let bits = 0;
  for (let i = 0; i < 32; i++) if ((n >>> i) & 1) bits++;
  return bits;
};

/** Parse /proc/net/route into human-readable routes (LOG-03). */
export function parseKernelRoutes(text: string): KernelRoute[] {
  const out: KernelRoute[] = [];
  const rows = text.split('\n').slice(1).map((line) => line.trim().split(/\s+/));
  const bigEndian = isBigEndianTable(rows.map((c) => c[7] ?? '').filter((m) => m.length === 8));
  for (const cols of rows) {
    const [iface = '', dest = '', gw = '', , , , metric = '', mask = ''] = cols;
    if (!iface || dest.length !== 8 || mask.length !== 8) continue;
    const targetIp = hexIp4(dest, bigEndian);
    const gwIp = hexIp4(gw, bigEndian);
    if (!targetIp) continue;
    out.push({
      iface,
      target: `${targetIp}/${hexMaskPrefix(mask)}`,
      gateway: !gwIp || gwIp === '0.0.0.0' ? 'direct' : gwIp,
      metric: Number(metric) || 0
    });
  }
  return out;
}

/** The device the router sends internet traffic to now, '' when unknown. */
export function defaultRouteDevice(routes: readonly KernelRoute[]): string {
  const all = routes.filter((r) => r.target === '0.0.0.0/0');
  return all.reduce<KernelRoute | undefined>((best, r) => (!best || (r.metric ?? 0) < (best.metric ?? 0) ? r : best), undefined)?.iface ?? '';
}

/** Merge kernel /proc/net/route entries with netifd interface routes without duplicates. */
export function mergeRoutes(kernel: KernelRoute[], ifaces: readonly InterfaceStatus[]): KernelRoute[] {
  const out = [...kernel];
  const seen = new Set(kernel.map((r) => `${r.iface}|${r.target}|${r.gateway}`));
  for (const iface of ifaces) {
    for (const rt of iface.route) {
      const item = { iface: iface.interface ?? '', target: `${rt.target}/${rt.mask ?? 0}`, gateway: rt.nexthop || 'direct' };
      const key = `${item.iface}|${item.target}|${item.gateway}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
  }
  return out;
}

/** Kernel IPv4 routing table from /proc/self/net/route (rpcd symlink-safe path, as HW-188). */
export async function getKernelRoutes(client: UbusClient = defaultUbusClient): Promise<KernelRoute[]> {
  try {
    const text = await readFileText('/proc/self/net/route', client, { retries: 0 });
    return parseKernelRoutes(text);
  } catch {
    const text = await readFileText('/proc/net/route', client, { retries: 0 }).catch(() => '');
    return text ? parseKernelRoutes(text) : [];
  }
}

/** Any up non-LAN interface address in 100.64.0.0/10 (Tailscale CGNAT clash, TS-02). */
export async function findCgnatUplinkIp(client: UbusClient = defaultUbusClient): Promise<string> {
  const d = await callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client);
  for (const iface of d.interface) {
    if (!iface.up || iface.interface === 'lan' || iface.interface === 'loopback') continue;
    if (/^tailscale/.test(iface.l3_device || iface.device || '')) continue; // its own address, not the provider's
    const hit = iface['ipv4-address'].find((a) => isCgnatIp(a.address));
    if (hit?.address) return hit.address;
  }
  return '';
}

export function formatClock(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
