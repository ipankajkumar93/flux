import { tr } from './i18n';
import { DEFAULT_NETMASK, PROBE_HOST, TIMEOUT_MS } from './defaults';
import { defaultUbusClient, type UbusClient } from './ubus';
import { execFile } from './exec';
import { getWan, type WanStatus } from './net';
import { isHostnameOrIp, isIfname, isIntIn, isIpv4, isIpv6, isMac, isNetmask, isUnicastMac, maskToPrefix, prefixToMask } from './validate';
import { findSubnetClash } from './segmentsModel';
import { gatewayProblem, ownAddressProblem } from './addressRules';
import { hasHiddenOption } from './secretOptions';
import { DeviceStatusMap, InterfaceDump, callChecked, getUciConfig, getUciSection, type UciSection } from './schemas';

const readDump = (client: UbusClient) =>
  callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client).catch(() => null);

export interface WanCfg {
  iface?: string;
  proto: string;
  username: string;
  /** What was typed. The saved one is never read back: blank keeps it. */
  password: string;
  /** A password is saved on the router (its value is not sent to the browser). */
  passwordSaved?: boolean;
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
export function findWifiUplink(wirelessVals: Record<string, Record<string, unknown>>, iface: string): string {
  for (const s of Object.values(wirelessVals ?? {})) {
    if (s?.['.type'] !== 'wifi-iface' || s.mode !== 'sta' || String(s.disabled ?? '0') === '1') continue;
    const nets = Array.isArray(s.network) ? s.network.map(String) : String(s.network ?? '').split(/\s+/);
    if (nets.includes(iface)) return String(s.ssid || 'Wi-Fi');
  }
  return '';
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));
const WAN_PROTOS = new Set(['dhcp', 'pppoe', 'pppoa', 'static', 'qmi', 'ncm', 'mbim', 'modemmanager', '3g']);

/** The IPv6 WAN interface: the dhcpv6 interface (preferring one named wan6); '' when none exists. */
export function findWan6Section(netVals: Record<string, Record<string, unknown>>): string {
  const isIf = (id: string) => netVals?.[id]?.['.type'] === 'interface';
  if (isIf('wan6')) return 'wan6';
  for (const [id, s] of Object.entries(netVals ?? {})) {
    if (s?.['.type'] === 'interface' && String(s.proto ?? '') === 'dhcpv6') return id;
  }
  return '';
}

function pickWanSection(netVals: Record<string, UciSection>, ifaceDump: InterfaceDump | null): string {
  const isCandidateSection = (name: string) =>
    Boolean(name && name !== 'lan' && name !== 'loopback' && netVals[name]?.['.type'] === 'interface');

  // Prefer active non-dynamic IPv4 uplink carrying the default route.
  for (const iface of ifaceDump?.interface ?? []) {
    const name = iface.interface ?? '';
    if (!name || iface.dynamic || name === 'wan6' || name.endsWith('_6')) continue;
    const hasDefV4 = iface.route.some((r) => r.target === '0.0.0.0');
    if (hasDefV4 && isCandidateSection(name)) return name;
  }

  if (isCandidateSection('wan')) return 'wan';

  for (const [id, s] of Object.entries(netVals)) {
    if (id === 'lan' || id === 'loopback' || id === 'wan6' || s['.type'] !== 'interface') continue;
    const p = text(s.proto).toLowerCase();
    if (p !== 'dhcpv6' && WAN_PROTOS.has(p)) return id;
  }
  return 'wan';
}

export async function resolveWanSection(client: UbusClient = defaultUbusClient): Promise<string> {
  const [netVals, ifaceDump] = await Promise.all([
    getUciConfig('network', client).catch(() => ({})),
    readDump(client)
  ]);
  return pickWanSection(netVals, ifaceDump);
}

const WAN_GW_ROUTE = 'flux_wan_gw';
const isSlash32 = (mask: string) => isNetmask(mask) && maskToPrefix(mask) === 32;

export async function loadWan(client: UbusClient = defaultUbusClient): Promise<WanCfg> {
  const iface = await resolveWanSection(client);
  const [v, w] = await Promise.all([
    getUciSection('network', iface, client), // no fallback (C-05): a guessed "dhcp" would be saved as real
    getUciConfig('wireless', client).catch(() => ({}))
  ]);
  const netmask = text(v.netmask) || DEFAULT_NETMASK;
  let gateway = text(v.gateway);
  if (!gateway && text(v.proto) === 'static' && isSlash32(netmask)) {
    const rt = await getUciSection('network', WAN_GW_ROUTE, client).catch(() => null);
    if (rt?.['.type'] === 'route' && text(rt.interface) === iface) gateway = text(rt.gateway);
  }
  const wifiUplink = findWifiUplink(w, iface);
  const dev = text(v.device || v.ifname);
  const vm = dev.match(/^(.+)\.(\d+)$/);
  return {
    iface,
    proto: text(v.proto) || 'dhcp',
    username: text(v.username),
    password: '',
    ipaddr: text(v.ipaddr),
    netmask,
    gateway,
    peerdns: v.peerdns !== '0',
    dns: Array.isArray(v.dns) ? v.dns.join(' ') : text(v.dns),
    device: vm ? vm[1]! : dev, // both groups are mandatory in the regex
    vlanId: vm ? vm[2]! : '',
    macaddr: text(v.macaddr),
    mtu: text(v.mtu),
    ...(hasHiddenOption(v, 'password') ? { passwordSaved: true } : {}),
    ...(wifiUplink ? { wifiUplink } : {}),
    ...(text(v.disabled) === '1' ? { wanDisabled: true } : {})
  };
}

export async function findActiveWanConflict(client: UbusClient = defaultUbusClient): Promise<string> {
  const [netVals, ifaceDump] = await Promise.all([
    getUciConfig('network', client).catch(() => ({})),
    readDump(client)
  ]);
  const wanSec = pickWanSection(netVals, ifaceDump);
  for (const iface of ifaceDump?.interface ?? []) {
    const name = iface.interface ?? '';
    if (name !== wanSec && name !== 'wan' && name !== 'wwan') continue;
    for (const a of iface['ipv4-address']) {
      const ip = a.address ?? '';
      const mask = a.mask != null ? prefixToMask(a.mask) : DEFAULT_NETMASK;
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
    const wrong = ownAddressProblem(c.ipaddr, c.netmask) || gatewayProblem(c.gateway, c.ipaddr, c.netmask);
    if (wrong) return wrong;
  }
  if (c.proto === 'pppoe' && !c.username.trim()) return 'Enter the PPPoE username from your provider';
  if (!c.peerdns) {
    const servers = c.dns.trim().split(/[\s,;]+/).filter(Boolean);
    if (!servers.length) return "Add at least one DNS server, or use your ISP's DNS";
    const bad = servers.find((d) => !isIpv4(d) && !isIpv6(d));
    if (bad) return `"${bad}" is not a valid DNS server address`;
  }
  if (c.vlanId.trim() && !isIntIn(c.vlanId, 1, 4094)) return 'ISP VLAN ID must be between 1 and 4094';
  if (c.macaddr.trim() && !isUnicastMac(c.macaddr)) {
    return !isMac(c.macaddr)
      ? 'Cloned MAC must look like AA:BB:CC:DD:EE:FF'
      : tr(
          'wan.clonedMacUnicast',
          'Cloned MAC must be a unicast address (not all zeros, broadcast, or a group address)'
        );
  }
  if (c.mtu.trim() && !isIntIn(c.mtu, 576, 9000)) return 'MTU must be between 576 and 9000';
  if (c.device.trim() && !isIfname(c.device)) return 'The WAN device name is not valid';
  return '';
}

/**
 * Devices the WAN may use: the live device list minus the LAN bridge and its ports (C-19), so the
 * picker cannot put the WAN on the network this session arrives through. The current device stays.
 */
export function wanDeviceChoices(
  names: string[],
  netVals: Record<string, Record<string, unknown>>,
  current: string,
  liveBridgeMembers: string[] = []
): string[] {
  const lanDev = text(netVals?.lan?.device || netVals?.lan?.ifname).split('.')[0] || 'br-lan';
  const blocked = new Set<string>([lanDev]);
  for (const s of Object.values(netVals ?? {})) {
    if (s?.['.type'] === 'device' && text(s.name) === lanDev) {
      const ports = Array.isArray(s.ports) ? s.ports : text(s.ports).split(/\s+/);
      for (const p of ports) if (p) blocked.add(String(p));
    }
  }
  for (const m of liveBridgeMembers) if (m) blocked.add(m);
  return Array.from(new Set([...(current ? [current] : []), ...names])).filter((n) => n === current || !blocked.has(n));
}

export async function loadWanDeviceChoices(names: string[], current: string, client: UbusClient = defaultUbusClient): Promise<string[]> {
  const [netVals, devStatus] = await Promise.all([
    getUciConfig('network', client).catch((): Record<string, UciSection> => ({})),
    callChecked(DeviceStatusMap, 'network.device', 'status', {}, {}, client).catch(() => null)
  ]);
  const lanDev = text(netVals.lan?.device || netVals.lan?.ifname).split('.')[0] || 'br-lan';
  const liveMembers = devStatus?.[lanDev]?.['bridge-members'] ?? [];
  return wanDeviceChoices(names, netVals, current, liveMembers);
}

function overlapText(c: WanCfg, network: Record<string, UciSection>, iface: string, dump: InterfaceDump | null): string {
  if (c.proto !== 'static') return '';
  const clash = findSubnetClash(c.ipaddr, c.netmask, { network, dhcp: {}, wireless: {}, firewall: {} }, iface, dump);
  return clash
    ? tr('wan.wanSubnetOverlapsChooseA', 'WAN subnet {ipaddr} overlaps {source} ({ip}). Choose a different WAN IP or renumber {source}.', { ipaddr: c.ipaddr, source: clash.source, ip: clash.ip })
    : '';
}
/** The overlap check of stageWan, for the page: said before the review, not after it. */
export async function wanOverlap(c: WanCfg, client: UbusClient = defaultUbusClient): Promise<string> {
  if (c.proto !== 'static') return '';
  const [network, dump] = await Promise.all([getUciConfig('network', client), readDump(client)]);
  return overlapText(c, network, c.iface?.trim() || pickWanSection(network, dump), dump);
}

export async function saveWan(c: WanCfg, client: UbusClient = defaultUbusClient): Promise<void> {
  await stageWan(c, client);
  await client.uciApplyRollback();
}

/** Validates and stages the WAN settings without applying (callers batch them into one apply). */
export async function stageWan(c: WanCfg, client: UbusClient = defaultUbusClient): Promise<void> {
  const [netVals, ifaceDump] = await Promise.all([
    getUciConfig('network', client), // must succeed: clash check + section pick
    readDump(client)
  ]);
  const iface = c.iface?.trim() || pickWanSection(netVals, ifaceDump);
  const wl = await getUciConfig('wireless', client).catch(() => ({}));
  if (findWifiUplink(wl, iface)) {
    // Re-checked here (not only in the UI): these settings would be silently ignored on a Wi-Fi uplink.
    if (c.vlanId.trim()) throw new Error(tr('wan.anIspVlanCannotBe', 'An ISP VLAN cannot be used on a Wi-Fi internet connection.'));
    if (c.macaddr.trim()) throw new Error(tr('wan.macCloningForAWi', 'MAC cloning for a Wi-Fi internet connection is set in the Wi-Fi client settings, not here.'));
    if (c.proto === 'pppoe') throw new Error(tr('wan.pppoeIsNotAvailableOn', 'PPPoE is not available on a Wi-Fi internet connection.'));
  }

  const invalid = wanProblem(c); // after the Wi-Fi checks, whose messages are more specific
  if (invalid) throw new Error(invalid);

  const overlap = overlapText(c, netVals, iface, ifaceDump);
  if (overlap) throw new Error(overlap);
  // peerdns defaults to on: write only the non-default, so Flux does not add noise to the config.
  const values: Record<string, unknown> = { proto: c.proto, ...(c.peerdns ? {} : { peerdns: '0' }) };
  if (c.proto === 'pppoe') {
    values.username = c.username;
    // Blank = not typed. Writing it would empty the saved password and cut the internet.
    if (c.password) values.password = c.password;
  }
  const slash32Gw = c.proto === 'static' && isSlash32(c.netmask) && Boolean(c.gateway.trim());
  if (c.proto === 'static') {
    values.ipaddr = c.ipaddr;
    values.netmask = c.netmask;
    if (!slash32Gw) values.gateway = c.gateway;
  }
  const prevDev = text(
    (netVals[iface] as Record<string, unknown> | undefined)?.device ||
      (netVals[iface] as Record<string, unknown> | undefined)?.ifname
  );
  const baseDev = (c.device || '').trim();
  const vlan = (c.vlanId || '').trim();
  const nextDev = baseDev ? (vlan ? `${baseDev}.${vlan}` : baseDev) : '';
  if (nextDev) {
    values.device = nextDev;
  }
  if (c.macaddr.trim()) values.macaddr = c.macaddr.trim().toUpperCase();
  if (c.mtu.trim()) values.mtu = c.mtu.trim();

  const customDns = !c.peerdns && c.dns.trim() ? c.dns.trim().split(/[\s,;]+/).filter(Boolean) : null;
  if (customDns && customDns.length) values.dns = customDns;

  // Deletes of absent options are already no-ops (ignoreMissing in stage()); anything else is a real
  // failure and must stop the save instead of committing a half-staged config (C-01).
  await client.uciSet('network', iface, values);
  // Keep wan6 on the same tagged/untagged device when it explicitly referenced the old WAN device (HW-181).
  if (nextDev && prevDev && nextDev !== prevDev) {
    const wan6 = findWan6Section(netVals);
    if (wan6 && wan6 !== iface && text((netVals[wan6] as Record<string, unknown> | undefined)?.device) === prevDev) {
      await client.uciSet('network', wan6, { device: nextDev });
    }
  }
  // Only DHCP and static never use credentials: pppoa/3g/qmi/ncm/mbim/modemmanager keep theirs (C-06).
  if (c.proto === 'dhcp' || c.proto === 'static') {
    await client.uciDelete('network', iface, 'username');
    await client.uciDelete('network', iface, 'password');
  }
  // Another type can keep its own values there: MAP-E and MAP-T their address range, 6in4 the end of the tunnel.
  const before = (netVals[iface] as Record<string, unknown> | undefined)?.proto;
  if (c.proto === 'dhcp' || c.proto === 'pppoe' || (c.proto !== 'static' && before !== c.proto)) {
    await client.uciDelete('network', iface, 'ipaddr');
    await client.uciDelete('network', iface, 'netmask');
    await client.uciDelete('network', iface, 'gateway');
  } else if (slash32Gw) {
    // OpenWrt netifd needs an explicit onlink default route for /32 static WANs (WAN-06).
    await client.uciDelete('network', iface, 'gateway');
    const rtVals = { interface: iface, target: '0.0.0.0', netmask: '0.0.0.0', gateway: c.gateway.trim(), onlink: '1' };
    if (netVals[WAN_GW_ROUTE]?.['.type'] === 'route') await client.uciSet('network', WAN_GW_ROUTE, rtVals);
    else await client.uciAdd('network', 'route', WAN_GW_ROUTE, rtVals);
  }
  if (!slash32Gw && netVals[WAN_GW_ROUTE]) {
    await client.uciDelete('network', WAN_GW_ROUTE);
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

export async function testWanPing(host: string = PROBE_HOST, client: UbusClient = defaultUbusClient): Promise<{ ok: boolean; output: string }> {
  if (!isHostnameOrIp(host)) throw new Error(tr('wan.invalidHostOrIp', 'Invalid host or IP'));
  const r = await execFile('ping', ['-c', '3', '-w', '5', host.trim()], { timeoutMs: TIMEOUT_MS.wanPing, retries: 0 }, client);
  return { ok: r.ok, output: (r.stdout || r.stderr).trim() };
}

export async function getWanLive(client: UbusClient = defaultUbusClient): Promise<WanStatus> {
  return getWan(client);
}
