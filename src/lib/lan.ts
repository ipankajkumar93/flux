import { tr } from './i18n';
import { DEFAULT_NETMASK, PUBLIC_DNS } from './defaults';
import { defaultUbusClient, uciSet, uciAdd, uciDelete, uciApplyRollback, type UbusClient } from './ubus';
import { applyWithVerifiedConfirm } from './confirm';
import {
  badDhcpDns, dhcpDnsList, ip4ToInt, isDnsmasqServer, isRebindDomain, isHostnameOrIp, isIfname, isIntIn, isIpv4, isIpv6, isLeaseTime, isNetmask, maskToPrefix, prefixToMask,
  subnetsOverlap
} from './validate';
import { collectExistingSubnets } from './segmentsModel';
import { dumpWithUplink } from './uplinkRange';
import { ownAddressProblem } from './addressRules';
import { carriesManagementPath } from './mgmtGuard';
import { t } from './i18n';
import {
  DeviceStatusMap,
  DhcpLeases,
  InterfaceDump,
  MeshStatus,
  callChecked,
  getUciConfig,
  getUciSection,
  type UciSection
} from './schemas';

export interface LanCfg {
  ipaddr: string;
  netmask: string;
  dhcp: boolean;
  start: string;
  limit: string;
  leasetime: string;
  dhcpDnsOption: string; // e.g. DHCP option 6 (custom DNS pushed to LAN clients)
}

export interface DnsCfg {
  id: string;
  domain: string;
  rebindProtection: boolean;
  /** Domains whose names may point to private addresses although the protection is on (HW-77). */
  rebindDomains: string[];
  boguspriv: boolean;
  authoritative: boolean;
  logqueries: boolean;
  servers: string[];
  noresolv: boolean;
}

export interface NetInterfaceStatus {
  name: string;
  proto: string;
  device: string;
  up: boolean;
  pending: boolean;
  ipv4: string[];
  ipv6: string[];
  uptimeSec: number;
}

export interface ActiveLease {
  mac: string;
  ip: string;
  hostname: string;
  expiresSec: number;
}

export interface LocalDomain {
  id: string;
  name: string;
  ip: string;
}

export interface LocalCname {
  id: string;
  cname: string;
  target: string;
}

export interface StaticRoute {
  id: string;
  iface: string;
  target: string;
  netmask: string;
  gateway: string;
}

export interface BridgeVlan {
  id: string;
  device: string;
  vlan: string;
  ports: string[];
}

export const DNS_PRESETS = [
  { id: 'isp', label: 'Use ISP / Upstream DNS', servers: [] as string[] },
  { id: 'cf', label: 'Cloudflare (1.1.1.1)', servers: [...PUBLIC_DNS.cloudflare] },
  { id: 'quad9', label: 'Quad9 Security (9.9.9.9)', servers: [...PUBLIC_DNS.quad9] },
  { id: 'google', label: 'Google (8.8.8.8)', servers: [...PUBLIC_DNS.google] },
  { id: 'adguard', label: 'AdGuard DNS (94.140.14.14)', servers: [...PUBLIC_DNS.adguard] }
];

/** DNS server list typed into a TagInput ("1.1.1.1 1.0.0.1", commas or semicolons allowed). */
export function splitDnsServers(text: string): string[] {
  return String(text || '').trim().split(/[\s,;]+/).filter(Boolean);
}

/**
 * Which DNS preset button is lit: 'isp' while the provider's DNS is used, a provider whose exact
 * servers are entered, otherwise 'custom'. Shared by LAN (dnsmasq forwarders) and WAN (peerdns/dns).
 */
export function dnsPresetId(useIsp: boolean, servers: string): string {
  if (useIsp) return 'isp';
  const typed = splitDnsServers(servers).join(' ');
  return DNS_PRESETS.find((p) => p.id !== 'isp' && p.servers.join(' ') === typed)?.id ?? 'custom';
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));
function toArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

export async function loadLan(client: UbusClient = defaultUbusClient): Promise<LanCfg> {
  // No fallback values on a failed read (C-04): the form must not show invented settings that a
  // save would then really apply. The screen shows its error state instead.
  const [n, d] = await Promise.all([
    getUciSection('network', 'lan', client),
    getUciSection('dhcp', 'lan', client)
  ]);
  const nv = n;
  const dv = d;
  const raw = String((Array.isArray(nv.ipaddr) ? nv.ipaddr[0] : nv.ipaddr) ?? '');
  const [addr, prefix] = raw.split('/') as [string, string | undefined]; // split always yields >=1 part
  const opts = toArr(dv.dhcp_option);
  const opt6 = opts.find((o) => o.startsWith('6,'));
  return {
    ipaddr: addr,
    netmask: prefix ? prefixToMask(+prefix) : nv.netmask != null ? text(nv.netmask) : DEFAULT_NETMASK,
    dhcp: dv.ignore !== '1',
    start: String(dv.start ?? '100'),
    limit: String(dv.limit ?? '150'),
    leasetime: String(dv.leasetime ?? '12h'),
    dhcpDnsOption: opt6 ? opt6.slice(2) : ''
  };
}

/**
 * Problem with the LAN address / DHCP fields, '' when valid. Checked by saveLan itself (C-15), so a
 * caller that skips the screen's checks cannot write an invalid address or pool.
 */
export function lanProblem(c: LanCfg): string {
  if (!isIpv4(c.ipaddr)) return 'Enter a valid router address (e.g. 192.168.1.1)';
  if (!isNetmask(c.netmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0)';
  const wrong = ownAddressProblem(c.ipaddr, c.netmask);
  if (wrong) return wrong;
  if (c.dhcp) {
    if (!isIntIn(c.start, 0, 65535) || !isIntIn(c.limit, 1, 65535)) return 'The DHCP address pool is not valid';
    const start = Number(c.start);
    const limit = Number(c.limit);
    const net = (ip4ToInt(c.ipaddr) & ip4ToInt(c.netmask)) >>> 0;
    const own = ip4ToInt(c.ipaddr) >>> 0;
    if (limit === 1 && ((net + start) >>> 0) === own)
      return tr('lan.poolOnlyRouter', 'The DHCP pool cannot contain only the router’s own address.');
    if (!isLeaseTime(c.leasetime)) return 'Lease time looks like 12h, 30m or 7d, two minutes or more';
  }
  return lanDnsProblem(c);
}

/** Why the Custom DHCP DNS cannot be saved, or ''. Not written while DHCP is off. */
export function lanDnsProblem(c: Pick<LanCfg, 'dhcp' | 'dhcpDnsOption'>): string {
  const bad = c.dhcp ? badDhcpDns(c.dhcpDnsOption || '') : undefined;
  return bad ? tr('lan.customDnsNotAnAddress', 'Custom DHCP DNS: "{value}" is not an IPv4 address (e.g. 1.1.1.1)', { value: bad }) : '';
}

/**
 * What to write to network.lan for a new address. On 25.12 `ipaddr` is a CIDR list
 * ('192.168.1.1/24'); rewriting it as ipaddr+netmask would flatten it and drop extra LAN addresses
 * (verified on hardware), so the list form is kept (shared by saveLan and Router mode, C-09).
 */
export function lanAddressWrite(
  curLan: Record<string, unknown> | undefined,
  ip: string,
  netmask: string
): { values: Record<string, unknown>; dropNetmask: boolean } {
  const curList = curLan?.ipaddr;
  if (Array.isArray(curList) || text(curList).includes('/')) {
    const rest = (Array.isArray(curList) ? curList.slice(1) : []).map(String);
    return {
      values: { proto: 'static', ipaddr: [`${ip.trim()}/${maskToPrefix(netmask.trim())}`, ...rest] },
      dropNetmask: curLan?.netmask !== undefined
    };
  }
  return { values: { proto: 'static', ipaddr: ip.trim(), netmask: netmask.trim() }, dropNetmask: false };
}

function overlapText(c: LanCfg, network: Record<string, UciSection>, dump: InterfaceDump | null): string {
  const existing = collectExistingSubnets({ network, dhcp: {}, wireless: {}, firewall: {} }, 'lan', dump);
  const clash = existing.find((s) => subnetsOverlap(c.ipaddr, c.netmask, s.ip, s.mask));
  return clash
    ? tr('lan.lanSubnetOverlapsChooseA', 'LAN subnet {ipaddr} overlaps {source} ({ip}). Choose a non-overlapping subnet.', { ipaddr: c.ipaddr, source: clash.source, ip: clash.ip })
    : '';
}
/** The overlap check of saveLan, for the page: said before the review, not after it. */
export async function lanOverlap(c: LanCfg, client: UbusClient = defaultUbusClient): Promise<string> {
  const [network, dump] = await Promise.all([getUciConfig('network', client), dumpWithUplink(client).catch(() => null)]);
  return overlapText(c, network, dump);
}

export async function saveLan(c: LanCfg, client: UbusClient = defaultUbusClient): Promise<void> {
  const bad = lanProblem(c);
  if (bad) throw new Error(bad);
  const [netVals, ifaceDump, mesh, dhcpLan] = await Promise.all([
    getUciConfig('network', client), // must succeed: decides what to write (C-04)
    dumpWithUplink(client).catch(() => null),
    callChecked(MeshStatus, 'flux.mesh', 'status', {}, { retries: 0 }, client).catch(() => null),
    getUciSection('dhcp', 'lan', client)
  ]);
  // An Adopted AP sits on the Gateway's network: turning its DHCP server on would hand out a
  // second set of addresses there. Enforced here too, not only by the disabled toggle.
  const dhcpWasOn = text(dhcpLan.ignore) !== '1';
  if (c.dhcp && !dhcpWasOn && mesh?.role === 'agent' && mesh?.mode !== 'monitor') {
    throw new Error(tr('lan.thisRouterIsAnAdopted', 'This router is an Adopted AP: the Gateway hands out addresses on this network, so DHCP stays off here.'));
  }
  const overlap = overlapText(c, netVals, ifaceDump);
  if (overlap) throw new Error(overlap);
  const prevRaw = text(netVals.lan?.ipaddr);
  const prevIp = prevRaw.split('/')[0]!.trim(); // split always yields >=1 part
  const prevMask = prevRaw.includes('/') ? prefixToMask(+prevRaw.split('/')[1]!) : (text(netVals.lan?.netmask) || DEFAULT_NETMASK);
  const expectIpChange = Boolean(prevIp && (prevIp !== c.ipaddr.trim() || prevMask !== c.netmask.trim()));

  // Touch network.lan only when the address really changes: rewriting it reloads netifd and, on
  // 25.12 where ipaddr is a CIDR list ('192.168.1.1/24'), used to flatten it to ipaddr+netmask and
  // drop any extra LAN addresses in that list (verified on hardware).
  const ipChanged = !prevIp || expectIpChange || text(netVals.lan?.proto) !== 'static';
  if (ipChanged) {
    const w = lanAddressWrite(netVals.lan, c.ipaddr, c.netmask);
    await client.uciSet('network', 'lan', w.values);
    if (w.dropNetmask) await client.uciDelete('network', 'lan', 'netmask');
  }
  const dv: Record<string, unknown> = c.dhcp
    ? { ignore: '0', start: c.start, limit: c.limit, leasetime: c.leasetime }
    : { ignore: '1' };
  // RA/DHCPv6 follow only the DHCP on/off switch (C-02): otherwise every LAN save would undo a
  // relay/hybrid mode chosen on the IPv6 screen.
  if (c.dhcp !== dhcpWasOn) {
    dv.ra = c.dhcp ? 'server' : 'disabled';
    dv.dhcpv6 = c.dhcp ? 'server' : 'disabled';
  }
  // Change only the DNS (option 6) entry and keep every other DHCP option (C-03).
  const curOpts = toArr(dhcpLan.dhcp_option);
  const dnsList = c.dhcp ? dhcpDnsList(c.dhcpDnsOption || '') : [];
  const nextOpts = [...curOpts.filter((o) => !o.startsWith('6,')), ...(dnsList.length ? [`6,${dnsList.join(',')}`] : [])];
  const optsChanged = nextOpts.join('\u0000') !== curOpts.join('\u0000');
  if (optsChanged && nextOpts.length) dv.dhcp_option = nextOpts;
  await client.uciSet('dhcp', 'lan', dv);
  if (optsChanged && !nextOpts.length) await client.uciDelete('dhcp', 'lan', 'dhcp_option');
  await client.uciApplyRollback(120, expectIpChange);
}

export async function loadDnsAndRecords(client: UbusClient = defaultUbusClient): Promise<{
  dns: DnsCfg;
  domains: LocalDomain[];
  cnames: LocalCname[];
}> {
  const values = await getUciConfig('dhcp', client).catch(() => ({}));
  let dns: DnsCfg = {
    id: '@dnsmasq[0]',
    domain: 'lan',
    rebindProtection: true,
    rebindDomains: [],
    boguspriv: true,
    authoritative: false,
    logqueries: false,
    servers: [],
    noresolv: false
  };
  const domains: LocalDomain[] = [];
  const cnames: LocalCname[] = [];

  for (const [id, s] of Object.entries(values)) {
    if (s['.type'] === 'dnsmasq') {
      dns = {
        id,
        domain: text(s.domain) || 'lan',
        rebindProtection: s.rebind_protection !== '0',
        rebindDomains: toArr(s.rebind_domain),
        boguspriv: s.boguspriv !== '0',
        authoritative: s.authoritative === '1',
        logqueries: s.logqueries === '1',
        servers: toArr(s.server),
        noresolv: s.noresolv === '1'
      };
    } else if (s['.type'] === 'domain') {
      domains.push({ id, name: text(s.name), ip: text(s.ip) });
    } else if (s?.['.type'] === 'cname') {
      cnames.push({ id, cname: text(s.cname), target: text(s.target) });
    }
  }
  return { dns, domains, cnames };
}

/**
 * HIL HW-13: whether dnsmasq should skip the provider's resolvers. "Use ISP" needs them ('0'); a
 * provider preset (Cloudflare, Quad9…) is an explicit choice, so only its servers answer ('1': with
 * '0' dnsmasq still sent most queries to the ISP on hardware). Custom servers keep the loaded value
 * (C-11: forcing it dropped a deliberate ISP fallback).
 */
export function noresolvFor(useIsp: boolean, servers: string[], loaded: boolean): boolean {
  if (useIsp || !servers.length) return false;
  return dnsPresetId(false, servers.join(' ')) === 'custom' ? loaded : true;
}

/**
 * HIL HW-14: the `local` option to write with a new domain suffix, or null to leave it. It follows the
 * suffix only while it is the plain `/<old suffix>/` OpenWrt sets up; a custom `local` stays.
 */
export function localFollowingDomain(curLocal: string, curDomain: string, newDomain: string): string | null {
  const from = curDomain || 'lan';
  if (newDomain === from || curLocal !== `/${from}/`) return null;
  return `/${newDomain}/`;
}

export async function saveDnsCfg(d: DnsCfg): Promise<void> {
  const badServer = d.servers.find((x) => !isDnsmasqServer(x));
  if (badServer) throw new Error(tr('lan.isNotAValidDns', '"{badServer}" is not a valid DNS server entry.', { badServer }));
  const badDomain = d.rebindDomains.find((x) => !isRebindDomain(x));
  if (badDomain) throw new Error(tr('lan.isNotAValidDomain', '"{badDomain}" is not a valid domain name.', { badDomain }));
  const domain = d.domain.trim() || 'lan';
  const cur = await getUciSection('dhcp', d.id).catch(() => null); // unreadable: leave `local` alone
  const local = cur ? localFollowingDomain(text(cur.local), text(cur.domain), domain) : null;
  const vals: Record<string, unknown> = {
    domain,
    ...(local ? { local } : {}),
    rebind_protection: d.rebindProtection ? '1' : '0',
    boguspriv: d.boguspriv ? '1' : '0',
    authoritative: d.authoritative ? '1' : '0',
    logqueries: d.logqueries ? '1' : '0',
    // Keep the loaded value (C-11): forcing it on dropped the ISP/auto-DNS fallback the user had set up.
    noresolv: d.noresolv ? '1' : '0'
  };
  if (d.servers.length) vals.server = d.servers;
  if (d.rebindDomains.length) vals.rebind_domain = [...d.rebindDomains];
  await uciSet('dhcp', d.id, vals);
  if (!d.servers.length) await uciDelete('dhcp', d.id, 'server');
  if (!d.rebindDomains.length) await uciDelete('dhcp', d.id, 'rebind_domain');
  await applyWithVerifiedConfirm({ configs: ['dhcp'] });
}

export async function addLocalDomain(name: string, ip: string): Promise<void> {
  if (!isHostnameOrIp(name) || !isIpv4(ip)) throw new Error(tr('lan.enterAValidHostnameAnd', 'Enter a valid hostname and IPv4 address'));
  await uciAdd('dhcp', 'domain', undefined, { name: name.trim(), ip: ip.trim() });
  await applyWithVerifiedConfirm({ configs: ['dhcp'] });
}
export async function deleteDhcpSection(id: string): Promise<void> {
  await uciDelete('dhcp', id);
  await applyWithVerifiedConfirm({ configs: ['dhcp'] });
}
const sameName = (v: string): string => v.trim().toLowerCase().replace(/\.$/, '');
/**
 * Why this alias cannot be added, or ''. dnsmasq 2.93 does not start with a second alias of the same name or with a loop
 * (tried in a container), and then the home has neither DNS nor DHCP.
 */
export function cnameProblem(cname: string, target: string, existing: Pick<LocalCname, 'cname' | 'target'>[]): string {
  const name = (v: string) => isHostnameOrIp(v) && !isIpv4(v) && !isIpv6(v);
  if (!name(cname) || !name(target)) return tr('lan.enterValidAliasAndTarget', 'Enter valid alias and target hostnames');
  const next = new Map(existing.map((c) => [sameName(c.cname), sameName(c.target)]));
  const alias = sameName(cname);
  if (next.has(alias)) return tr('lan.aliasExists', 'The alias "{alias}" already exists. Remove it first.', { alias });
  let at: string | undefined = sameName(target);
  for (const seen = new Set<string>(); at !== undefined && !seen.has(at); at = next.get(at)) {
    if (at === alias) return tr('lan.aliasLoop', 'The alias "{alias}" would point back to itself', { alias });
    seen.add(at);
  }
  return '';
}
export async function addLocalCname(cname: string, target: string): Promise<void> {
  const existing = Object.values(await getUciConfig('dhcp'))
    .filter((s) => s['.type'] === 'cname')
    .map((s) => ({ cname: text(s.cname), target: text(s.target) }));
  const bad = cnameProblem(cname, target, existing);
  if (bad) throw new Error(bad);
  await uciAdd('dhcp', 'cname', undefined, { cname: cname.trim(), target: target.trim() });
  await applyWithVerifiedConfirm({ configs: ['dhcp'] });
}

export async function loadActiveLeases(): Promise<ActiveLease[]> {
  const r = await callChecked(DhcpLeases, 'luci-rpc', 'getDHCPLeases').catch(() => ({ dhcp_leases: [] }));
  return r.dhcp_leases.map((l) => ({
    mac: String(l.macaddr ?? '').toUpperCase(),
    ip: String(l.ipaddr ?? ''),
    hostname: String(l.hostname && l.hostname !== '*' ? l.hostname : ''),
    expiresSec: Number(l.expires ?? 0)
  }));
}

export async function loadRoutesAndVlans(): Promise<{ routes: StaticRoute[]; vlans: BridgeVlan[]; bridges: string[] }> {
  const [values, devSt] = await Promise.all([
    getUciConfig('network').catch(() => ({})),
    callChecked(DeviceStatusMap, 'network.device', 'status').catch(() => ({}))
  ]);
  const routes: StaticRoute[] = [];
  const vlans: BridgeVlan[] = [];
  const bridgeSet = new Set<string>();
  for (const [id, s] of Object.entries(values)) {
    if (s['.type'] === 'route') {
      routes.push({
        id,
        iface: text(s.interface) || 'lan',
        target: text(s.target),
        netmask: text(s.netmask) || DEFAULT_NETMASK,
        gateway: text(s.gateway)
      });
    } else if (s['.type'] === 'bridge-vlan') {
      const dev = text(s.device) || 'br-lan';
      bridgeSet.add(dev);
      vlans.push({
        id,
        device: dev,
        vlan: text(s.vlan),
        ports: toArr(s.ports)
      });
    } else if (s['.type'] === 'device' && text(s.type) === 'bridge') {
      const name = text(s.name);
      if (name) bridgeSet.add(name);
    }
  }
  for (const [name, d] of Object.entries(devSt)) {
    if (d.type === 'bridge' || d['bridge-members']) {
      bridgeSet.add(name);
    }
  }
  if (!bridgeSet.size) bridgeSet.add('br-lan');
  return { routes, vlans, bridges: Array.from(bridgeSet) };
}

/** Network address of `ip`/`mask` (e.g. 10.20.0.5/255.255.255.0 -> 10.20.0.0). */
export function routeNetwork(ip: string, mask: string): string {
  const n = (ip4ToInt(ip) & ip4ToInt(mask)) >>> 0;
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

/**
 * Add a static route. The target is stored as the NETWORK address: the kernel installs
 * 10.20.0.0/24 for "10.20.0.5 / 255.255.255.0" (verified on 25.12.6), so storing the host form
 * made Flux show a route that does not match the live routing table. Returns the stored target.
 * Refused: a network this router is on, a gateway that cannot work (HW-64) and a target that already has a route
 * (HW-76), all in routeRules.ts.
 */
export async function addStaticRoute(rt: Omit<StaticRoute, 'id'>): Promise<string> {
  if (!isIfname(rt.iface) || !isIpv4(rt.target) || !isNetmask(rt.netmask) || !isIpv4(rt.gateway)) {
    throw new Error(tr('lan.enterValidTargetNetmaskAnd', 'Enter valid target, netmask, and gateway IPs'));
  }
  const target = routeNetwork(rt.target.trim(), rt.netmask.trim());
  const { routeProblem } = await import('./routeRules'); // on demand: this module is loaded with every page
  const bad = await routeProblem({ iface: rt.iface, target, netmask: rt.netmask.trim(), gateway: rt.gateway.trim() });
  if (bad) throw new Error(bad);
  await uciAdd('network', 'route', undefined, {
    interface: rt.iface,
    target,
    netmask: rt.netmask.trim(),
    gateway: rt.gateway.trim()
  });
  await uciApplyRollback();
  return target;
}
export async function deleteNetworkSection(id: string): Promise<void> {
  await uciDelete('network', id);
  await uciApplyRollback();
}
// Raw bridge-vlan editing was removed (it could switch br-lan into VLAN filtering and cut every
// unlisted LAN port off, verified on 25.12.6). VLANs are managed only through Network Segments.

export async function loadInterfaces(client: UbusClient = defaultUbusClient): Promise<NetInterfaceStatus[]> {
  const list = (await callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client)).interface;
  return list.map((iface) => {
    const v4 = iface['ipv4-address'].map((a) => (a.address ? `${a.address}/${a.mask ?? 24}` : '')).filter(Boolean);
    const v6 = iface['ipv6-address'].map((a) => (a.address ? `${a.address}/${a.mask ?? 64}` : '')).filter(Boolean);
    return {
      name: iface.interface ?? '',
      proto: iface.proto ?? 'none',
      device: iface.l3_device || iface.device || '',
      up: Boolean(iface.up),
      pending: Boolean(iface.pending),
      ipv4: v4,
      ipv6: v6,
      uptimeSec: iface.uptime ?? 0
    };
  }).filter((x) => x.name);
}

export async function interfaceAction(
  name: string,
  action: 'up' | 'down' | 'restart',
  opts: { confirmedLosingAccess?: boolean } = {},
  client: UbusClient = defaultUbusClient
): Promise<void> {
  if (!isIfname(name)) throw new Error(tr('lan.invalidInterfaceName', 'Invalid interface name'));
  if (action !== 'up') {
    // Enforced here, not only in the UI (S-25): restart is two calls (`down`, then `up`), and on the
    // interface carrying this session the `up` can never arrive.
    const iface = (await loadInterfaces(client)).find((i) => i.name === name);
    const host = typeof location !== 'undefined' ? location.hostname : '';
    const path = iface ? carriesManagementPath(iface, host) : 'unknown';
    if (action === 'restart' && path === 'yes') throw new Error(t('iface.restartMgmtBlocked', { name }));
    if (action === 'down' && path !== 'no' && !opts.confirmedLosingAccess) {
      throw new Error(t('iface.stopMgmtNeedsConfirm', { name }));
    }
  }
  if (action === 'restart') {
    await client.call(`network.interface.${name}`, 'down', {}, { retries: 0 });
    await client.call(`network.interface.${name}`, 'up', {}, { retries: 0 });
  } else {
    await client.call(`network.interface.${name}`, action, {}, { retries: 0 });
  }
}
