import { call, defaultUbusClient, uciGet, uciSet, uciAdd, uciDelete, uciApplyRollback, type UbusClient } from './ubus';
import { applyWithVerifiedConfirm } from './confirm';
import {
  ip4ToInt, isDnsmasqServer, isHostnameOrIp, isIfname, isIntIn, isIpv4, isLeaseTime, isNetmask, maskToPrefix, prefixToMask,
  subnetsOverlap
} from './validate';
import { collectExistingSubnets } from './segmentsModel';
import { carriesManagementPath } from './mgmtGuard';
import { t } from './i18n';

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
  { id: 'cf', label: 'Cloudflare (1.1.1.1)', servers: ['1.1.1.1', '1.0.0.1'] },
  { id: 'quad9', label: 'Quad9 Security (9.9.9.9)', servers: ['9.9.9.9', '149.112.112.112'] },
  { id: 'google', label: 'Google (8.8.8.8)', servers: ['8.8.8.8', '8.8.4.4'] },
  { id: 'adguard', label: 'AdGuard DNS (94.140.14.14)', servers: ['94.140.14.14', '94.140.15.15'] }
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

const DEFAULT_NETMASK = '255.255.255.0';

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
    client.call<any>('uci', 'get', { config: 'network', section: 'lan' }),
    client.call<any>('uci', 'get', { config: 'dhcp', section: 'lan' })
  ]);
  const nv = n?.values ?? {};
  const dv = d?.values ?? {};
  const raw = String((Array.isArray(nv.ipaddr) ? nv.ipaddr[0] : nv.ipaddr) ?? '');
  const [addr, prefix] = raw.split('/') as [string, string | undefined]; // split always yields >=1 part
  const opts = toArr(dv.dhcp_option);
  const opt6 = opts.find((o) => o.startsWith('6,'));
  return {
    ipaddr: addr,
    netmask: prefix ? prefixToMask(+prefix) : (nv.netmask ?? DEFAULT_NETMASK),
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
  if (c.dhcp) {
    if (!isIntIn(c.start, 0, 65535) || !isIntIn(c.limit, 1, 65535)) return 'The DHCP address pool is not valid';
    if (!isLeaseTime(c.leasetime)) return 'Lease time looks like 12h, 30m or 7d';
  }
  return '';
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

export async function saveLan(c: LanCfg, client: UbusClient = defaultUbusClient): Promise<void> {
  const bad = lanProblem(c);
  if (bad) throw new Error(bad);
  const [netRes, ifaceDump, mesh, dhcpRes] = await Promise.all([
    client.call<any>('uci', 'get', { config: 'network' }), // must succeed: decides what to write (C-04)
    client.call<any>('network.interface', 'dump').catch(() => null),
    client.call<any>('flux.mesh', 'status', {}, { retries: 0 }).catch(() => null),
    client.call<any>('uci', 'get', { config: 'dhcp', section: 'lan' })
  ]);
  // An Adopted AP sits on the Gateway's network: turning its DHCP server on would hand out a
  // second set of addresses there. Enforced here too, not only by the disabled toggle.
  const dhcpWasOn = text(dhcpRes?.values?.ignore) !== '1';
  if (c.dhcp && !dhcpWasOn && mesh?.role === 'agent' && mesh?.mode !== 'monitor') {
    throw new Error("This router is an Adopted AP: the Gateway hands out addresses on this network, so DHCP stays off here.");
  }
  const netVals = netRes?.values ?? netRes ?? {};
  const existing = collectExistingSubnets(
    { network: netVals, dhcp: {}, wireless: {}, firewall: {} },
    'lan',
    ifaceDump
  );
  const clash = existing.find((s) => subnetsOverlap(c.ipaddr, c.netmask, s.ip, s.mask));
  if (clash) {
    throw new Error(`LAN subnet ${c.ipaddr} overlaps ${clash.source} (${clash.ip}). Choose a non-overlapping subnet.`);
  }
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
  const curOpts = toArr(dhcpRes?.values?.dhcp_option);
  const dnsList = c.dhcp ? (c.dhcpDnsOption || '').trim().split(/[\s,;]+/).filter(Boolean) : [];
  const nextOpts = [...curOpts.filter((o) => !o.startsWith('6,')), ...(dnsList.length ? [`6,${dnsList.join(',')}`] : [])];
  const optsChanged = nextOpts.join('\u0000') !== curOpts.join('\u0000');
  if (optsChanged && nextOpts.length) dv.dhcp_option = nextOpts;
  await client.uciSet('dhcp', 'lan', dv);
  if (optsChanged && !nextOpts.length) await client.uciDelete('dhcp', 'lan', 'dhcp_option');
  await client.uciApplyRollback(120, expectIpChange);
}

export async function loadDnsAndRecords(): Promise<{
  dns: DnsCfg;
  domains: LocalDomain[];
  cnames: LocalCname[];
}> {
  const r = await uciGet('dhcp').catch(() => ({ values: {} }));
  const values = (r as any)?.values ?? r ?? {};
  let dns: DnsCfg = {
    id: '@dnsmasq[0]',
    domain: 'lan',
    rebindProtection: true,
    boguspriv: true,
    authoritative: false,
    logqueries: false,
    servers: [],
    noresolv: false
  };
  const domains: LocalDomain[] = [];
  const cnames: LocalCname[] = [];

  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] === 'dnsmasq') {
      dns = {
        id,
        domain: text(s.domain) || 'lan',
        rebindProtection: s.rebind_protection !== '0',
        boguspriv: s.boguspriv !== '0',
        authoritative: s.authoritative === '1',
        logqueries: s.logqueries === '1',
        servers: toArr(s.server),
        noresolv: s.noresolv === '1'
      };
    } else if (s?.['.type'] === 'domain') {
      domains.push({ id, name: text(s.name), ip: text(s.ip) });
    } else if (s?.['.type'] === 'cname') {
      cnames.push({ id, cname: text(s.cname), target: text(s.target) });
    }
  }
  return { dns, domains, cnames };
}

export async function saveDnsCfg(d: DnsCfg): Promise<void> {
  const badServer = d.servers.find((x) => !isDnsmasqServer(x));
  if (badServer) throw new Error(`"${badServer}" is not a valid DNS server entry.`);
  const vals: Record<string, unknown> = {
    domain: d.domain.trim() || 'lan',
    rebind_protection: d.rebindProtection ? '1' : '0',
    boguspriv: d.boguspriv ? '1' : '0',
    authoritative: d.authoritative ? '1' : '0',
    logqueries: d.logqueries ? '1' : '0',
    // Keep the loaded value (C-11): forcing it on dropped the ISP/auto-DNS fallback the user had set up.
    noresolv: d.noresolv ? '1' : '0'
  };
  if (d.servers.length) vals.server = d.servers;
  await uciSet('dhcp', d.id, vals);
  if (!d.servers.length) await uciDelete('dhcp', d.id, 'server');
  await applyWithVerifiedConfirm({ configs: ['dhcp'] });
}

export async function addLocalDomain(name: string, ip: string): Promise<void> {
  if (!isHostnameOrIp(name) || !isIpv4(ip)) throw new Error('Enter a valid hostname and IPv4 address');
  await uciAdd('dhcp', 'domain', undefined, { name: name.trim(), ip: ip.trim() });
  await applyWithVerifiedConfirm({ configs: ['dhcp'] });
}
export async function deleteDhcpSection(id: string): Promise<void> {
  await uciDelete('dhcp', id);
  await applyWithVerifiedConfirm({ configs: ['dhcp'] });
}
export async function addLocalCname(cname: string, target: string): Promise<void> {
  if (!isHostnameOrIp(cname) || !isHostnameOrIp(target)) throw new Error('Enter valid alias and target hostnames');
  await uciAdd('dhcp', 'cname', undefined, { cname: cname.trim(), target: target.trim() });
  await applyWithVerifiedConfirm({ configs: ['dhcp'] });
}

export async function loadActiveLeases(): Promise<ActiveLease[]> {
  const r = await call<any>('luci-rpc', 'getDHCPLeases').catch(() => ({ dhcp_leases: [] }));
  return (r?.dhcp_leases ?? []).map((l: any) => ({
    mac: String(l.macaddr ?? '').toUpperCase(),
    ip: String(l.ipaddr ?? ''),
    hostname: String(l.hostname && l.hostname !== '*' ? l.hostname : ''),
    expiresSec: Number(l.expires ?? 0)
  }));
}

export async function loadRoutesAndVlans(): Promise<{ routes: StaticRoute[]; vlans: BridgeVlan[]; bridges: string[] }> {
  const [r, devSt] = await Promise.all([
    uciGet('network').catch(() => ({ values: {} })),
    call<Record<string, any>>('network.device', 'status').catch(() => ({}))
  ]);
  const values = (r as any)?.values ?? r ?? {};
  const routes: StaticRoute[] = [];
  const vlans: BridgeVlan[] = [];
  const bridgeSet = new Set<string>();
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] === 'route') {
      routes.push({
        id,
        iface: text(s.interface) || 'lan',
        target: text(s.target),
        netmask: text(s.netmask) || '255.255.255.0',
        gateway: text(s.gateway)
      });
    } else if (s?.['.type'] === 'bridge-vlan') {
      const dev = text(s.device) || 'br-lan';
      bridgeSet.add(dev);
      vlans.push({
        id,
        device: dev,
        vlan: text(s.vlan),
        ports: toArr(s.ports)
      });
    } else if (s?.['.type'] === 'device' && text(s.type) === 'bridge') {
      const name = text(s.name);
      if (name) bridgeSet.add(name);
    }
  }
  for (const [name, d] of Object.entries<any>(devSt ?? {})) {
    if (d?.type === 'bridge' || Array.isArray(d?.['bridge-members'])) {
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
 */
export async function addStaticRoute(rt: Omit<StaticRoute, 'id'>): Promise<string> {
  if (!isIfname(rt.iface) || !isIpv4(rt.target) || !isNetmask(rt.netmask) || !isIpv4(rt.gateway)) {
    throw new Error('Enter valid target, netmask, and gateway IPs');
  }
  const target = routeNetwork(rt.target.trim(), rt.netmask.trim());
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
  const r = await client.call<{ interface?: any[] }>('network.interface', 'dump', {});
  const list = Array.isArray(r?.interface) ? r.interface : [];
  return list.map((iface) => {
    const v4 = Array.isArray(iface['ipv4-address'])
      ? iface['ipv4-address'].map((a: any) => (a?.address ? `${a.address}/${a.mask ?? 24}` : '')).filter(Boolean)
      : [];
    const v6 = Array.isArray(iface['ipv6-address'])
      ? iface['ipv6-address'].map((a: any) => (a?.address ? `${a.address}/${a.mask ?? 64}` : '')).filter(Boolean)
      : [];
    return {
      name: String(iface.interface ?? ''),
      proto: String(iface.proto ?? 'none'),
      device: String(iface.l3_device || iface.device || ''),
      up: Boolean(iface.up),
      pending: Boolean(iface.pending),
      ipv4: v4,
      ipv6: v6,
      uptimeSec: Number(iface.uptime ?? 0)
    };
  }).filter((x) => x.name);
}

export async function interfaceAction(
  name: string,
  action: 'up' | 'down' | 'restart',
  opts: { confirmedLosingAccess?: boolean } = {},
  client: UbusClient = defaultUbusClient
): Promise<void> {
  if (!isIfname(name)) throw new Error('Invalid interface name');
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
