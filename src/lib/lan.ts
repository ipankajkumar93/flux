import { call, uciGet, uciSet, uciAdd, uciDelete, uciApply, uciApplyRollback } from './ubus';
import { isIfname, prefixToMask, subnetsOverlap } from './validate';
import { collectExistingSubnets } from './segmentsModel';

export interface LanCfg {
  ipaddr: string;
  netmask: string;
  dhcp: boolean;
  start: string;
  limit: string;
  leasetime: string;
  dhcpDnsOption: string; // e.g. DHCP option 6 (custom DNS pushed to LAN clients)
}

/** Plain-language before/after list of what an Apply on the LAN page will change,
 *  shown in the review dialog before anything is committed. */
export function describeLanChanges(prev: LanCfg, next: LanCfg, ipBase = ''): string[] {
  const out: string[] = [];
  const pool = (c: LanCfg) => {
    const start = Number(c.start), limit = Number(c.limit);
    if (!Number.isFinite(start) || !Number.isFinite(limit) || limit < 1) return `start ${c.start}, size ${c.limit}`;
    return ipBase ? `${ipBase}${start} – ${ipBase}${start + limit - 1}` : `${start} – ${start + limit - 1}`;
  };
  const row = (label: string, a: string, b: string) => { if (a !== b) out.push(`${label}: ${a || '(none)'} → ${b || '(none)'}`); };
  row('Router address', prev.ipaddr.trim(), next.ipaddr.trim());
  row('Subnet mask', prev.netmask.trim(), next.netmask.trim());
  row('Hand out addresses (DHCP)', prev.dhcp ? 'on' : 'off', next.dhcp ? 'on' : 'off');
  if (next.dhcp) {
    row('DHCP pool', prev.dhcp ? pool(prev) : '(off)', pool(next));
    row('Lease time', prev.leasetime, next.leasetime);
    row('Custom DHCP DNS', prev.dhcpDnsOption.trim(), next.dhcpDnsOption.trim());
  }
  return out;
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

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));
function toArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

export async function loadLan(): Promise<LanCfg> {
  const [n, d] = await Promise.all([
    call<any>('uci', 'get', { config: 'network', section: 'lan' }).catch(() => ({ values: {} })),
    call<any>('uci', 'get', { config: 'dhcp', section: 'lan' }).catch(() => ({ values: {} }))
  ]);
  const nv = n?.values ?? {};
  const dv = d?.values ?? {};
  const raw = String((Array.isArray(nv.ipaddr) ? nv.ipaddr[0] : nv.ipaddr) ?? '192.168.1.1');
  const [addr, prefix] = raw.split('/');
  const opts = toArr(dv.dhcp_option);
  const opt6 = opts.find((o) => o.startsWith('6,'));
  return {
    ipaddr: addr,
    netmask: prefix ? prefixToMask(+prefix) : (nv.netmask ?? '255.255.255.0'),
    dhcp: dv.ignore !== '1',
    start: String(dv.start ?? '100'),
    limit: String(dv.limit ?? '150'),
    leasetime: String(dv.leasetime ?? '12h'),
    dhcpDnsOption: opt6 ? opt6.slice(2) : ''
  };
}

export async function saveLan(c: LanCfg): Promise<void> {
  const [netRes, ifaceDump] = await Promise.all([
    call<any>('uci', 'get', { config: 'network' }).catch(() => ({ values: {} })),
    call<any>('network.interface', 'dump').catch(() => null)
  ]);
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
  const prevIp = prevRaw.split('/')[0].trim();
  const prevMask = prevRaw.includes('/') ? prefixToMask(+prevRaw.split('/')[1]) : (text(netVals.lan?.netmask) || '255.255.255.0');
  const expectIpChange = Boolean(prevIp && (prevIp !== c.ipaddr.trim() || prevMask !== c.netmask.trim()));

  await uciSet('network', 'lan', { proto: 'static', ipaddr: c.ipaddr.trim(), netmask: c.netmask.trim() });
  const dv: Record<string, unknown> = c.dhcp
    ? {
        ignore: '0',
        ra: 'server',
        dhcpv6: 'server',
        start: c.start,
        limit: c.limit,
        leasetime: c.leasetime
      }
    : {
        ignore: '1',
        ra: 'disabled',
        dhcpv6: 'disabled'
      };
  if (c.dhcp && c.dhcpDnsOption && c.dhcpDnsOption.trim()) {
    const dnsList = c.dhcpDnsOption.trim().split(/[\s,;]+/).filter(Boolean);
    if (dnsList.length) dv.dhcp_option = [`6,${dnsList.join(',')}`];
  }
  await uciSet('dhcp', 'lan', dv);
  if (!c.dhcp || !c.dhcpDnsOption || !c.dhcpDnsOption.trim().split(/[\s,;]+/).filter(Boolean).length) {
    await uciDelete('dhcp', 'lan', 'dhcp_option').catch(() => {});
  }
  await uciApplyRollback(120, expectIpChange);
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
  const vals: Record<string, unknown> = {
    domain: d.domain.trim() || 'lan',
    rebind_protection: d.rebindProtection ? '1' : '0',
    boguspriv: d.boguspriv ? '1' : '0',
    authoritative: d.authoritative ? '1' : '0',
    logqueries: d.logqueries ? '1' : '0',
    noresolv: d.servers.length ? '1' : '0'
  };
  if (d.servers.length) vals.server = d.servers;
  await uciSet('dhcp', d.id, vals);
  if (!d.servers.length) await uciDelete('dhcp', d.id, 'server').catch(() => {});
  await uciApply();
}

export async function addLocalDomain(name: string, ip: string): Promise<void> {
  await uciAdd('dhcp', 'domain', undefined, { name: name.trim(), ip: ip.trim() });
  await uciApply();
}
export async function deleteDhcpSection(id: string): Promise<void> {
  await uciDelete('dhcp', id);
  await uciApply();
}
export async function addLocalCname(cname: string, target: string): Promise<void> {
  await uciAdd('dhcp', 'cname', undefined, { cname: cname.trim(), target: target.trim() });
  await uciApply();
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

export async function addStaticRoute(rt: Omit<StaticRoute, 'id'>): Promise<void> {
  await uciAdd('network', 'route', undefined, {
    interface: rt.iface,
    target: rt.target.trim(),
    netmask: rt.netmask.trim(),
    gateway: rt.gateway.trim()
  });
  await uciApplyRollback();
}
export async function deleteNetworkSection(id: string): Promise<void> {
  await uciDelete('network', id);
  await uciApplyRollback();
}
export async function addBridgeVlan(device: string, vlan: string, ports: string[]): Promise<void> {
  await uciAdd('network', 'bridge-vlan', undefined, { device, vlan, ports });
  await uciApplyRollback();
}

export async function loadInterfaces(): Promise<NetInterfaceStatus[]> {
  const r = await call<{ interface?: any[] }>('network.interface', 'dump', {});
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

export async function interfaceAction(name: string, action: 'up' | 'down' | 'restart'): Promise<void> {
  if (!isIfname(name)) throw new Error('Invalid interface name');
  if (action === 'restart') {
    await call(`network.interface.${name}`, 'down', {}, { retries: 0 });
    await call(`network.interface.${name}`, 'up', {}, { retries: 0 });
  } else {
    await call(`network.interface.${name}`, action, {}, { retries: 0 });
  }
}
