import { defaultUbusClient, type UbusClient } from './ubus';
import { getWan, type WanStatus } from './net';
import { isHostnameOrIp, isIfname, isIntIn, isIpv4, isIpv6, isMac, isNetmask, prefixToMask } from './validate';
import { findSubnetClash } from './segmentsModel';

export interface WanCfg {
  iface?: string;
  proto: string;
  username: string;
  password: string;
  ipaddr: string;
  netmask: string;
  gateway: string;
  peerdns: boolean;
  dns: string;
  // Enhanced WAN fields
  device: string;
  vlanId: string;
  macaddr: string;
  mtu: string;
  /** Set when this WAN is a Wi-Fi client (sta) uplink: SSID it connects to. ISP VLAN, MAC clone
   *  and PPPoE do not apply to it (the network section has no device; wireless owns the link). */
  wifiUplink?: string;
  /** The WAN section is disabled (access-point modes): internet arrives through the LAN instead. */
  wanDisabled?: boolean;
}

/** SSID of the enabled Wi-Fi client (sta) interface attached to network `iface`, if any. */
export function findWifiUplink(wirelessVals: Record<string, any>, iface: string): string {
  for (const s of Object.values<any>(wirelessVals ?? {})) {
    if (s?.['.type'] !== 'wifi-iface' || s.mode !== 'sta' || String(s.disabled ?? '0') === '1') continue;
    const nets = Array.isArray(s.network) ? s.network.map(String) : String(s.network ?? '').split(/\s+/);
    if (nets.includes(iface)) return String(s.ssid || 'Wi-Fi');
  }
  return '';
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));
const WAN_PROTOS = new Set(['dhcp', 'pppoe', 'pppoa', 'static', 'qmi', 'ncm', 'mbim', 'modemmanager', '3g']);

function pickWanSection(netVals: Record<string, any>, ifaceDump: any): string {
  const isCandidateSection = (name: string) =>
    Boolean(name && name !== 'lan' && name !== 'loopback' && netVals[name]?.['.type'] === 'interface');

  // Prefer active non-dynamic IPv4 uplink carrying the default route.
  for (const iface of ifaceDump?.interface ?? []) {
    const name = String(iface?.interface ?? '');
    if (!name || iface?.dynamic || name === 'wan6' || name.endsWith('_6')) continue;
    const hasDefV4 = Array.isArray(iface?.route) && iface.route.some((r: any) => r?.target === '0.0.0.0');
    if (hasDefV4 && isCandidateSection(name)) return name;
  }

  if (isCandidateSection('wan')) return 'wan';

  for (const [id, s] of Object.entries<any>(netVals)) {
    if (id === 'lan' || id === 'loopback' || id === 'wan6' || s?.['.type'] !== 'interface') continue;
    const p = text(s.proto).toLowerCase();
    if (p !== 'dhcpv6' && WAN_PROTOS.has(p)) return id;
  }
  return 'wan';
}

export async function resolveWanSection(client: UbusClient = defaultUbusClient): Promise<string> {
  const [netRes, ifaceDump] = await Promise.all([
    client.call<any>('uci', 'get', { config: 'network' }).catch(() => ({ values: {} })),
    client.call<any>('network.interface', 'dump').catch(() => null)
  ]);
  return pickWanSection(netRes?.values ?? netRes ?? {}, ifaceDump);
}

export async function loadWan(client: UbusClient = defaultUbusClient): Promise<WanCfg> {
  const iface = await resolveWanSection(client);
  const [r, w] = await Promise.all([
    client.uciGet('network', iface), // no fallback (C-05): a guessed "dhcp" would be saved as real
    client.call<any>('uci', 'get', { config: 'wireless' }).catch(() => null)
  ]);
  const v = (r as any)?.values ?? r ?? {};
  const wifiUplink = findWifiUplink(w?.values ?? {}, iface);
  const dev = text(v.device || v.ifname);
  const vm = dev.match(/^(.+)\.(\d+)$/);
  return {
    iface,
    proto: text(v.proto) || 'dhcp',
    username: text(v.username),
    password: text(v.password),
    ipaddr: text(v.ipaddr),
    netmask: text(v.netmask) || '255.255.255.0',
    gateway: text(v.gateway),
    peerdns: v.peerdns !== '0',
    dns: Array.isArray(v.dns) ? v.dns.join(' ') : text(v.dns),
    device: vm ? vm[1]! : dev, // both groups are mandatory in the regex
    vlanId: vm ? vm[2]! : '',
    macaddr: text(v.macaddr),
    mtu: text(v.mtu),
    ...(wifiUplink ? { wifiUplink } : {}),
    ...(text(v.disabled) === '1' ? { wanDisabled: true } : {})
  };
}

export async function findActiveWanConflict(client: UbusClient = defaultUbusClient): Promise<string> {
  const [netRes, ifaceDump] = await Promise.all([
    client.call<any>('uci', 'get', { config: 'network' }).catch(() => ({ values: {} })),
    client.call<any>('network.interface', 'dump').catch(() => null)
  ]);
  const netVals = netRes?.values ?? netRes ?? {};
  const wanSec = pickWanSection(netVals, ifaceDump);
  for (const iface of ifaceDump?.interface ?? []) {
    const name = String(iface?.interface ?? '');
    if (name !== wanSec && name !== 'wan' && name !== 'wwan') continue;
    for (const a of iface?.['ipv4-address'] ?? []) {
      const ip = String(a?.address ?? '');
      const mask = a?.mask != null ? prefixToMask(Number(a.mask)) : '255.255.255.0';
      const clash = findSubnetClash(ip, mask, { network: netVals, dhcp: {}, wireless: {}, firewall: {} }, name, ifaceDump);
      if (clash) return `Active ${name} (${ip}) overlaps ${clash.source} (${clash.ip}). Move the affected local subnet to avoid routing conflicts.`;
    }
  }
  return '';
}

/** Problem with the WAN form fields, '' when valid. Also enforced by stageWan (C-15). */
export function wanProblem(c: WanCfg): string {
  if (c.proto === 'static') {
    if (!isIpv4(c.ipaddr)) return 'Enter a valid IP address from your provider';
    if (!isNetmask(c.netmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0)';
    if (!isIpv4(c.gateway)) return 'Enter a valid gateway address';
  }
  if (c.proto === 'pppoe' && !c.username.trim()) return 'Enter the PPPoE username from your provider';
  if (!c.peerdns) {
    const servers = c.dns.trim().split(/[\s,;]+/).filter(Boolean);
    if (!servers.length) return "Add at least one DNS server, or use your ISP's DNS";
    const bad = servers.find((d) => !isIpv4(d) && !isIpv6(d));
    if (bad) return `"${bad}" is not a valid DNS server address`;
  }
  if (c.vlanId.trim() && !isIntIn(c.vlanId, 1, 4094)) return 'ISP VLAN ID must be between 1 and 4094';
  if (c.macaddr.trim() && !isMac(c.macaddr)) return 'Cloned MAC must look like AA:BB:CC:DD:EE:FF';
  if (c.mtu.trim() && !isIntIn(c.mtu, 576, 9000)) return 'MTU must be between 576 and 9000';
  if (c.device.trim() && !isIfname(c.device)) return 'The WAN device name is not valid';
  return '';
}

/**
 * Devices the WAN may use: the live device list minus the LAN bridge and its ports (C-19), so the
 * picker cannot put the WAN on the network this session arrives through. The current device stays.
 */
export function wanDeviceChoices(names: string[], netVals: Record<string, Record<string, unknown>>, current: string): string[] {
  const lanDev = text(netVals?.lan?.device || netVals?.lan?.ifname).split('.')[0] || 'br-lan';
  const blocked = new Set<string>([lanDev]);
  for (const s of Object.values(netVals ?? {})) {
    if (s?.['.type'] === 'device' && text(s.name) === lanDev) {
      const ports = Array.isArray(s.ports) ? s.ports : text(s.ports).split(/\s+/);
      for (const p of ports) if (p) blocked.add(String(p));
    }
  }
  return Array.from(new Set([...(current ? [current] : []), ...names])).filter((n) => n === current || !blocked.has(n));
}

export async function loadWanDeviceChoices(names: string[], current: string, client: UbusClient = defaultUbusClient): Promise<string[]> {
  const r = await client.call<{ values?: Record<string, Record<string, unknown>> }>('uci', 'get', { config: 'network' }).catch(() => null);
  return wanDeviceChoices(names, r?.values ?? {}, current);
}

export async function saveWan(c: WanCfg, client: UbusClient = defaultUbusClient): Promise<void> {
  await stageWan(c, client);
  await client.uciApplyRollback();
}

/** Validates and stages the WAN settings without applying (callers batch them into one apply). */
export async function stageWan(c: WanCfg, client: UbusClient = defaultUbusClient): Promise<void> {
  const [netRes, ifaceDump] = await Promise.all([
    client.call<any>('uci', 'get', { config: 'network' }), // must succeed: clash check + section pick
    client.call<any>('network.interface', 'dump').catch(() => null)
  ]);
  const netVals = netRes?.values ?? netRes ?? {};
  const iface = c.iface?.trim() || pickWanSection(netVals, ifaceDump);
  const wl = await client.call<any>('uci', 'get', { config: 'wireless' }).catch(() => null);
  if (findWifiUplink(wl?.values ?? {}, iface)) {
    // Re-checked here (not only in the UI): these settings would be silently ignored on a Wi-Fi uplink.
    if (c.vlanId.trim()) throw new Error('An ISP VLAN cannot be used on a Wi-Fi internet connection.');
    if (c.macaddr.trim()) throw new Error('MAC cloning for a Wi-Fi internet connection is set in the Wi-Fi client settings, not here.');
    if (c.proto === 'pppoe') throw new Error('PPPoE is not available on a Wi-Fi internet connection.');
  }

  const invalid = wanProblem(c); // after the Wi-Fi checks, whose messages are more specific
  if (invalid) throw new Error(invalid);

  if (c.proto === 'static') {
    const clash = findSubnetClash(
      c.ipaddr,
      c.netmask,
      { network: netVals, dhcp: {}, wireless: {}, firewall: {} },
      iface,
      ifaceDump
    );
    if (clash) {
      throw new Error(`WAN subnet ${c.ipaddr} overlaps ${clash.source} (${clash.ip}). Choose a different WAN IP or renumber ${clash.source}.`);
    }
  }
  // peerdns defaults to on: write only the non-default, so Flux does not add noise to the config.
  const values: Record<string, unknown> = { proto: c.proto, ...(c.peerdns ? {} : { peerdns: '0' }) };
  if (c.proto === 'pppoe') {
    values.username = c.username;
    values.password = c.password;
  }
  if (c.proto === 'static') {
    values.ipaddr = c.ipaddr;
    values.netmask = c.netmask;
    values.gateway = c.gateway;
  }
  const baseDev = (c.device || '').trim();
  const vlan = (c.vlanId || '').trim();
  if (baseDev) {
    values.device = vlan ? `${baseDev}.${vlan}` : baseDev;
  }
  if (c.macaddr.trim()) values.macaddr = c.macaddr.trim().toUpperCase();
  if (c.mtu.trim()) values.mtu = c.mtu.trim();

  const customDns = !c.peerdns && c.dns.trim() ? c.dns.trim().split(/[\s,;]+/).filter(Boolean) : null;
  if (customDns && customDns.length) values.dns = customDns;

  // Deletes of absent options are already no-ops (ignoreMissing in stage()); anything else is a real
  // failure and must stop the save instead of committing a half-staged config (C-01).
  await client.uciSet('network', iface, values);
  // Only DHCP and static never use credentials: pppoa/3g/qmi/ncm/mbim/modemmanager keep theirs (C-06).
  if (c.proto === 'dhcp' || c.proto === 'static') {
    await client.uciDelete('network', iface, 'username');
    await client.uciDelete('network', iface, 'password');
  }
  if (c.proto !== 'static') {
    await client.uciDelete('network', iface, 'ipaddr');
    await client.uciDelete('network', iface, 'netmask');
    await client.uciDelete('network', iface, 'gateway');
  }
  if (!customDns || !customDns.length) await client.uciDelete('network', iface, 'dns');
  if (c.peerdns) await client.uciDelete('network', iface, 'peerdns');
  if (!c.macaddr.trim()) await client.uciDelete('network', iface, 'macaddr');
  if (!c.mtu.trim()) await client.uciDelete('network', iface, 'mtu');
}

export async function reconnectWan(iface?: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const target = iface?.trim() || (await resolveWanSection(client));
  await client.call(`network.interface.${target}`, 'down', {}).catch(() => {});
  await client.call(`network.interface.${target}`, 'up', {});
}

export async function testWanPing(host = '1.1.1.1', client: UbusClient = defaultUbusClient): Promise<{ ok: boolean; output: string }> {
  if (!isHostnameOrIp(host)) throw new Error('Invalid host or IP');
  const r = await client.call<any>('file', 'exec', { command: 'ping', params: ['-c', '3', '-w', '5', host.trim()] }, { timeoutMs: 12_000, retries: 0 });
  const output = String(r?.stdout || r?.stderr || '').trim();
  return { ok: r?.code === 0, output };
}

export async function getWanLive(client: UbusClient = defaultUbusClient): Promise<WanStatus> {
  return getWan(client);
}
