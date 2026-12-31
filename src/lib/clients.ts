// Pure client discovery, topology scoping, and ARP/hint filtering helpers.
// Kept free of store/ubus imports so unit tests run directly under Node.
// (Type-only import below: erased at build time.)
import type { DeviceStatus, InterfaceStatus, UciSection } from './schemas';

export type DeviceKind =
  | 'd-phone' | 'd-laptop' | 'd-desktop' | 'd-tv' | 'd-game'
  | 'd-speaker' | 'd-tablet' | 'd-printer' | 'd-router' | 'd-cloud' | 'd-generic'
  | 'd-camera' | 'd-watch' | 'd-nas' | 'd-iot';

export type Band = '5' | '24' | '6' | 'wired' | '?';

export interface Client {
  id: string;
  name: string;
  mac: string;
  ip: string;
  kind: DeviceKind;
  band: Band;
  signal: number;
  signalDbm?: number | undefined;
  ifname?: string | undefined;
  /** Address of the access point whose Wi-Fi it is on, when that is not this router's own. */
  viaAp?: string | undefined;
}

export interface ArpEntry {
  ip: string;
  mac: string;
  dev: string;
}

export interface WirelessAssocEntry {
  band: Band;
  signal: number;
  signalDbm?: number | undefined;
  ifname: string;
}

export interface Ipv4Subnet {
  net: number;
  mask: number;
}

export interface KernelNeighbor {
  ip: string;
  mac: string;
  dev: string;
  nud: 'reachable' | 'stale' | 'permanent' | 'other';
}

export interface KernelFdbEntry {
  mac: string;
  dev: string;
  master?: string | undefined;
  local?: boolean | undefined;
}

export interface KernelClientsData {
  available: boolean;
  neighbors: KernelNeighbor[];
  fdb: KernelFdbEntry[];
  ap_wifi?: ApWifiClient[] | undefined;
  wifi_seen?: string[] | undefined;
}

/** A device on an access point's Wi-Fi, as the roaming service on this router knows it. */
export interface ApWifiClient {
  mac: string;
  ap: string;
  freq?: number | undefined;
  signal?: number | undefined;
}

export function bandFromFreq(mhz: number): Band {
  if (mhz >= 5925) return '6';
  if (mhz >= 4900) return '5';
  if (mhz >= 2400) return '24';
  return '?';
}

/** Signal bars (1 to 4) for a level in dBm; 3 when it is not known. */
export const signalBars = (dbm: number | undefined): number =>
  dbm == null ? 3 : dbm >= -55 ? 4 : dbm >= -66 ? 3 : dbm >= -77 ? 2 : 1;

/** By MAC; a device both routers still list for a moment while it moves counts where it is heard best. */
function apWifiByMac(list: ApWifiClient[]): Map<string, ApWifiClient> {
  const out = new Map<string, ApWifiClient>();
  for (const c of list) {
    const mac = c.mac.trim().toUpperCase();
    if (!MAC_RE.test(mac) || ipv4ToUint(c.ap) == null) continue;
    const prev = out.get(mac);
    if (!prev || (c.signal ?? -100) > (prev.signal ?? -100)) out.set(mac, c);
  }
  return out;
}

export interface TopologyScope {
  selfMacs: Set<string>;
  selfIps: Set<string>;
  upstreamDevices: Set<string>;
  bridgeDevs: Set<string>;
  wifiIfaces: Set<string>;
  upstreamSubnets: Ipv4Subnet[];
  lanSubnets: Ipv4Subnet[];
}

export const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;

const NAME_RULES: [RegExp, DeviceKind][] = [
  [/camera|\bcam\b|doorbell|reolink|hikvision|dahua|\barlo\b/i, 'd-camera'],
  [/watch/i, 'd-watch'],
  [/\bnas\b|synology|diskstation|qnap|truenas/i, 'd-nas'],
  [/shelly|tasmota|sonoff|\besp(32|8266|[_-][0-9a-f]{4,})|\bbulb\b|\blamp\b|\bhue\b|smart[ _-]?plug|thermostat/i, 'd-iot'],
  [/iphone|galaxy|pixel|phone|oneplus|xiaomi|redmi/i, 'd-phone'],
  [/ipad|tablet|\btab\b/i, 'd-tablet'],
  [/macbook|laptop|thinkpad|notebook/i, 'd-laptop'],
  [/imac|desktop|workstation|\bpc\b/i, 'd-desktop'],
  [/\btv\b|roku|firetv|chromecast|appletv|bravia|shield/i, 'd-tv'],
  [/playstation|\bps[45]\b|xbox|nintendo|switch/i, 'd-game'],
  [/echo|alexa|homepod|sonos|speaker/i, 'd-speaker'],
  [/printer|epson|canon|brother/i, 'd-printer']
];

export function guessKind(name: string): DeviceKind {
  for (const [re, k] of NAME_RULES) if (re.test(name)) return k;
  return 'd-generic';
}

function ipv4ToUint(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let val = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    val = ((val << 8) | n) >>> 0;
  }
  return val;
}

function makeSubnet(address: string, maskBits: unknown): Ipv4Subnet | null {
  const addr = ipv4ToUint(address);
  const bits = typeof maskBits === 'number' ? maskBits : Number(maskBits);
  if (addr == null || !Number.isInteger(bits) || bits < 1 || bits > 32) return null;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return { net: (addr & mask) >>> 0, mask };
}

function inSubnets(ip: string, subnets: Ipv4Subnet[]): boolean {
  const addr = ipv4ToUint(ip);
  if (addr == null) return false;
  return subnets.some((s) => ((addr & s.mask) >>> 0) === s.net);
}

/**
 * Pick one display IPv6 address: routable before link-local (fe80::/10). Strips the `/prefix`
 * that luci-rpc getDHCPLeases appends to `ip6addrs` entries. Returns '' when none is usable.
 */
export function pickIpv6(addrs: unknown[]): string {
  const clean = addrs
    .filter((a): a is string => typeof a === 'string')
    .map((a) => a.split('/')[0]!.trim())
    .filter((a) => a.includes(':') && a !== '::');
  return clean.find((a) => !/^fe[89ab]/i.test(a)) ?? clean[0] ?? '';
}

/** Strip OpenWrt's local dnsmasq search domain (e.g. `.lan`) from host hint names. */
export function stripLocalDomain(name: string, domain = 'lan'): string {
  const trimmed = name.trim();
  if (!trimmed || ipv4ToUint(trimmed) != null) return trimmed;
  const dom = domain.trim().replace(/^\.+|\.+$/g, '');
  if (!dom) return trimmed;
  const suffix = `.${dom.toLowerCase()}`;
  if (trimmed.toLowerCase().endsWith(suffix) && trimmed.length > suffix.length) {
    return trimmed.slice(0, -suffix.length);
  }
  return trimmed;
}

/** Parse /proc/net/arp so static-IP devices without DHCP leases are discovered with their interface. */
export function parseArpTable(text: string): ArpEntry[] {
  const out: ArpEntry[] = [];
  for (const line of text.split('\n').slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4) continue;
    const [ip, , flags, mac, , dev = ''] = cols;
    if (ip === undefined || mac === undefined) continue; // unreachable: cols.length >= 4
    // flags 0x0 = incomplete ARP entry
    if (flags === '0x0' || !MAC_RE.test(mac) || mac === '00:00:00:00:00:00') continue;
    if (dev === 'lo') continue;
    out.push({ ip, mac: mac.toUpperCase(), dev });
  }
  return out;
}

/**
 * Derive router-owned MACs/IPs and upstream (WAN / WWAN sta) devices and subnets
 * from OpenWrt runtime state without hardcoding board or interface names.
 */
export function buildTopologyScope(input: {
  devStatus?: Record<string, DeviceStatus> | null;
  ifaceDump?: { interface?: InterfaceStatus[] } | null;
  firewallValues?: Record<string, UciSection> | null;
  staIfaces?: string[];
  wifiIfaces?: string[];
}): TopologyScope {
  const selfMacs = new Set<string>();
  const selfIps = new Set<string>();
  const staSet = new Set<string>(input.staIfaces ?? []);
  const upstreamDevices = new Set<string>(input.staIfaces ?? []);
  const bridgeDevs = new Set<string>();
  const wifiIfaces = new Set<string>([...(input.wifiIfaces ?? []), ...(input.staIfaces ?? [])]);
  const upstreamSubnets: Ipv4Subnet[] = [];
  const lanSubnets: Ipv4Subnet[] = [];

  for (const [devName, dev] of Object.entries(input.devStatus ?? {})) {
    const m = typeof dev?.macaddr === 'string' ? dev.macaddr.trim() : '';
    if (m && MAC_RE.test(m)) selfMacs.add(m.toUpperCase());
    if (dev?.type === 'bridge' || Array.isArray(dev?.['bridge-members'])) {
      bridgeDevs.add(devName);
    }
  }

  const wanZoneIfaces = new Set<string>();
  const lanZoneIfaces = new Set<string>();
  for (const s of Object.values(input.firewallValues ?? {})) {
    if (s?.['.type'] !== 'zone') continue;
    const zoneName = String(s.name ?? '').toLowerCase();
    const nets = Array.isArray(s.network) ? s.network : s.network ? [s.network] : [];
    const isWanZone = zoneName === 'wan' || (String(s.masq ?? '') === '1' && zoneName !== 'lan');
    for (const net of nets) {
      const name = String(net);
      if (!name) continue;
      if (isWanZone) wanZoneIfaces.add(name);
      else lanZoneIfaces.add(name);
    }
  }

  for (const iface of input.ifaceDump?.interface ?? []) {
    for (const a of iface?.['ipv4-address'] ?? []) {
      if (a?.address) selfIps.add(String(a.address));
    }
    for (const a of iface?.['ipv6-address'] ?? []) {
      if (a?.address) selfIps.add(String(a.address));
    }

    const ifName = String(iface?.interface ?? '');
    if (!ifName || ifName === 'loopback') continue;

    const l3Dev = String(iface?.l3_device ?? '');
    const dev = String(iface?.device ?? '');
    const hasDefaultRoute =
      Array.isArray(iface?.route) &&
      iface.route.some((r: { target?: unknown } | null) => r?.target === '0.0.0.0' || r?.target === '::');
    const isExplicitLan = lanZoneIfaces.has(ifName) || /^lan\d*$/i.test(ifName);
    const isUpstream =
      wanZoneIfaces.has(ifName) ||
      (l3Dev !== '' && staSet.has(l3Dev)) ||
      (dev !== '' && staSet.has(dev)) ||
      (!isExplicitLan && (/^w?wan/i.test(ifName) || hasDefaultRoute));

    if (isUpstream) {
      if (l3Dev && !l3Dev.startsWith('@')) upstreamDevices.add(l3Dev);
      if (dev && !dev.startsWith('@')) upstreamDevices.add(dev);
      for (const a of iface?.['ipv4-address'] ?? []) {
        const sub = makeSubnet(String(a?.address ?? ''), a?.mask);
        if (sub) upstreamSubnets.push(sub);
      }
    } else {
      for (const a of iface?.['ipv4-address'] ?? []) {
        const sub = makeSubnet(String(a?.address ?? ''), a?.mask);
        if (sub) lanSubnets.push(sub);
      }
    }
  }

  return { selfMacs, selfIps, upstreamDevices, bridgeDevs, wifiIfaces, upstreamSubnets, lanSubnets };
}

/** Merge host hints, DHCP leases, AP wireless associations, and Netlink FDB/neighbor (or ARP) state. */
export function resolveClients(input: {
  hints: Record<string, Record<string, unknown> | null>;
  leases: { dhcp_leases?: Record<string, unknown>[]; dhcp6_leases?: Record<string, unknown>[] };
  assoc: Record<string, WirelessAssocEntry>;
  wifiOk: boolean;
  arp: ArpEntry[];
  arpOk?: boolean;
  kernelClients?: KernelClientsData | null;
  localDomain?: string;
  scope: TopologyScope;
  /** Also list Wi-Fi stations associated here that have no address yet (Devices only; pickers need an IP). */
  includeUnaddressedWifi?: boolean;
  /** Names the owner saved on this router, by MAC: they win over what a device calls itself (HW-97). */
  savedNames?: ReadonlyMap<string, string>;
}): Client[] {
  const { hints, leases, assoc, wifiOk, arp, arpOk = false, kernelClients, localDomain = 'lan', scope } = input;
  const keepNoIp = input.includeUnaddressedWifi === true;
  const selfMacs = new Set(scope.selfMacs);
  const { selfIps, upstreamDevices, bridgeDevs, wifiIfaces, upstreamSubnets, lanSubnets } = scope;

  const isUpstreamIp = (ip: string): boolean =>
    Boolean(ip) && inSubnets(ip, upstreamSubnets) && !inSubnets(ip, lanSubnets);

  const bridgedDevs = new Set(bridgeDevs);
  const wiredFdbMacs = new Set<string>();
  const wifiFdbMacs = new Set<string>();
  const useKernel = Boolean(kernelClients?.available && kernelClients.neighbors?.length);

  if (useKernel && kernelClients) {
    for (const f of kernelClients.fdb ?? []) {
      if (f?.master) bridgedDevs.add(f.master);
    }
    for (const f of kernelClients.fdb ?? []) {
      const mac = String(f?.mac ?? '').trim().toUpperCase();
      if (!MAC_RE.test(mac) || f?.local || selfMacs.has(mac)) continue;
      if (upstreamDevices.has(f.dev)) continue;
      if (wifiIfaces.has(f.dev)) wifiFdbMacs.add(mac);
      else if (!bridgedDevs.has(f.dev)) wiredFdbMacs.add(mac);
    }
  }

  const byMac = new Map<string, Client>();
  const put = (mac: string, patch: Partial<Client>) => {
    if (!MAC_RE.test(mac)) return;
    const m = mac.toUpperCase();
    const cur =
      byMac.get(m) ??
      ({ id: m.replace(/:/g, ''), name: '', mac: m, ip: '', kind: 'd-generic', band: '?', signal: 0 } as Client);
    byMac.set(m, {
      ...cur,
      ...patch,
      name: patch.name || cur.name,
      ip: patch.ip || cur.ip
    });
  };

  const leaseMacs = new Set<string>();
  for (const l of leases?.dhcp_leases ?? []) {
    const mac = String(l?.macaddr ?? '').trim().toUpperCase();
    const ip = String(l?.ipaddr ?? '');
    if (!MAC_RE.test(mac) || selfMacs.has(mac) || (ip && selfIps.has(ip))) continue;
    leaseMacs.add(mac);
    const host = l.hostname && l.hostname !== '*' ? stripLocalDomain(String(l.hostname), localDomain) : '';
    put(mac, { name: host, ip });
  }

  // IPv6 is only a fallback address: every live probe (neighbors, ARP) is IPv4, so an IPv6-only
  // station would otherwise have no `ip` and be dropped. IPv4 stays the displayed address when known.
  const ipv6ByMac = new Map<string, string>();
  for (const l of leases?.dhcp6_leases ?? []) {
    const mac = String(l?.macaddr ?? '').trim().toUpperCase(); // absent for non-LL DUIDs
    const ip6 = pickIpv6([l?.ip6addr, ...(Array.isArray(l?.ip6addrs) ? l.ip6addrs : [])]);
    if (!MAC_RE.test(mac) || selfMacs.has(mac) || !ip6 || selfIps.has(ip6)) continue;
    leaseMacs.add(mac);
    if (!ipv6ByMac.has(mac)) ipv6ByMac.set(mac, ip6);
    const host = l.hostname && l.hostname !== '*' ? stripLocalDomain(String(l.hostname), localDomain) : '';
    put(mac, { name: host });
  }

  const lanArpMacs = new Set<string>();
  const upstreamArpMacs = new Set<string>();

  if (useKernel && kernelClients) {
    const hasFdb = wiredFdbMacs.size > 0 || wifiFdbMacs.size > 0;
    for (const n of kernelClients.neighbors ?? []) {
      const mac = String(n?.mac ?? '').trim().toUpperCase();
      const ip = String(n?.ip ?? '');
      if (!MAC_RE.test(mac) || !ip || selfMacs.has(mac) || selfIps.has(ip)) continue;
      if ((n.dev && upstreamDevices.has(n.dev)) || (!n.dev && isUpstreamIp(ip))) {
        upstreamArpMacs.add(mac);
        continue;
      }
      if (assoc[mac]) {
        put(mac, { ip });
        continue;
      }
      const liveWired =
        hasFdb && bridgedDevs.has(n.dev)
          ? wiredFdbMacs.has(mac)
          : n.nud === 'reachable' || n.nud === 'permanent';
      if (!liveWired) continue;
      lanArpMacs.add(mac);
      put(mac, { ip });
    }
  } else {
    for (const a of arp) {
      if (selfMacs.has(a.mac) || selfIps.has(a.ip)) continue;
      if ((a.dev && upstreamDevices.has(a.dev)) || (!a.dev && isUpstreamIp(a.ip))) {
        upstreamArpMacs.add(a.mac);
        continue;
      }
      lanArpMacs.add(a.mac);
      put(a.mac, { ip: a.ip });
    }
  }

  for (const [rawMac, h] of Object.entries(hints ?? {})) {
    const mac = rawMac.trim().toUpperCase();
    if (!MAC_RE.test(mac) || selfMacs.has(mac)) continue;
    const hintIps = [
      h?.ipv4,
      ...(Array.isArray(h?.ipaddrs) ? h.ipaddrs : [])
    ].filter((x): x is string => typeof x === 'string' && x.length > 0);
    const ip = hintIps[0] ?? '';
    const hintIp6s: unknown[] = Array.isArray(h?.ip6addrs) ? h.ip6addrs : [];
    const ip6 = pickIpv6(hintIp6s);

    const confirmedLocal = Boolean(assoc[mac]) || leaseMacs.has(mac) || lanArpMacs.has(mac);
    if (!confirmedLocal) {
      if (hintIps.some((x) => selfIps.has(x))) continue;
      if (hintIp6s.some((x) => typeof x === 'string' && selfIps.has(x.split('/')[0]!))) continue;
      if (upstreamArpMacs.has(mac)) continue;
      if (hintIps.length && hintIps.every((x) => isUpstreamIp(x))) continue;
    }
    const hintName = h?.name || h?.host ? stripLocalDomain(String(h.name || h.host), localDomain) : '';
    if (ip6 && !selfIps.has(ip6) && !ipv6ByMac.has(mac)) ipv6ByMac.set(mac, ip6);
    put(mac, { name: hintName, ip });
  }

  // HW-58: a station associated to this router's Wi-Fi is connected here even when this router never learns
  // its address (a Monitored AP hands out none: the Gateway leases it, and the client may not talk IP to the AP).
  if (keepNoIp) for (const rawMac of Object.keys(assoc)) {
    const mac = rawMac.trim().toUpperCase();
    if (MAC_RE.test(mac) && !selfMacs.has(mac)) put(mac, {});
  }

  const apWifi = apWifiByMac(kernelClients?.ap_wifi ?? []);
  const wifiSeen = new Set((kernelClients?.wifi_seen ?? []).map((m) => m.trim().toUpperCase()));
  const liveProbeOk = useKernel || arpOk;
  const out: Client[] = [];
  for (const c of byMac.values()) {
    const ip = c.ip || ipv6ByMac.get(c.mac) || '';
    const inWifi = Boolean(assoc[c.mac]);
    if ((!ip && !(keepNoIp && inWifi)) || selfMacs.has(c.mac) || (ip && selfIps.has(ip))) continue;
    const inLanArp = lanArpMacs.has(c.mac);
    if (liveProbeOk && !inWifi && !inLanArp) continue;
    const confirmedLocal = inWifi || leaseMacs.has(c.mac) || inLanArp;
    if (!confirmedLocal && ip && isUpstreamIp(ip)) continue;

    const a = assoc[c.mac];
    const name = input.savedNames?.get(c.mac) || c.name || ip || c.mac;
    // On an access point's Wi-Fi this router only sees it behind that access point's cable: not a wired device.
    const via = a ? undefined : apWifi.get(c.mac);
    const band: Band = a ? a.band : via ? bandFromFreq(via.freq ?? 0) : wifiOk && !wifiSeen.has(c.mac) ? 'wired' : '?';
    const signal = a ? a.signal : via ? signalBars(via.signal) : band === 'wired' ? 4 : 0;
    out.push({
      ...c,
      ip,
      name,
      kind: guessKind(name),
      band,
      signal,
      signalDbm: a?.signalDbm ?? via?.signal,
      ifname: a?.ifname,
      ...(via ? { viaAp: via.ap } : {})
    });
  }
  return out.filter((c) => c.ip || (keepNoIp && assoc[c.mac])).sort((a, b) => a.name.localeCompare(b.name));
}
