// Which addresses may be written where (HW-64..HW-67, HW-69). A static route for the LAN's own network cuts the router off and
// outlives the rollback; a second reservation for one address stops dnsmasq, and with it DNS and DHCP for the home.
// Enforced here, in the lib, so no screen can go around it. A failed read refuses: nothing is written on a guess.
import { DEFAULT_NETMASK, WG_DEFAULT_SUBNET } from './defaults';
import { tr } from './i18n';
import { dumpWithUplink } from './uplinkRange';
import {
  DhcpLeases,
  type InterfaceDump,
  MeshNodes,
  callChecked,
  getUciConfig,
  noUciIfMissing,
  type UciSection
} from './schemas';
import { defaultUbusClient, type UbusClient } from './ubus';
import { ip4ToInt, isCidr4, isCidr6, isIpv4, isIpv6, isNetmask, maskToPrefix, prefixToMask } from './validate';

interface Net {
  /** Interface name in the network config. */
  name: string;
  /** Kernel device, when the interface is up. */
  dev: string;
  ip: string;
  prefix: number;
}

export const text = (v: unknown): string => (v == null ? '' : String(v)).trim();
const words = (v: unknown): string[] => (Array.isArray(v) ? v.map(text) : text(v).split(/\s+/)).filter(Boolean);
export const netOf = (ip: string, prefix: number): number => (ip4ToInt(ip) & ip4ToInt(prefixToMask(prefix))) >>> 0;
export const inNet = (ip: string, n: Net): boolean => netOf(ip, n.prefix) === netOf(n.ip, n.prefix);
/** A network with room for other devices (not a point-to-point or single address). */
export const shared = (n: Net): boolean => n.prefix < 31;
export const isNetworkAddress = (ip: string, n: Net): boolean =>
  shared(n) && ip4ToInt(ip) >>> 0 === netOf(n.ip, n.prefix);
export const isBroadcast = (ip: string, n: Net): boolean =>
  shared(n) && ip4ToInt(ip) >>> 0 === (netOf(n.ip, n.prefix) | (~ip4ToInt(prefixToMask(n.prefix)) >>> 0)) >>> 0;

/** Every IPv4 network this router is on: what runs now, plus the static addresses in the config. */
async function connectedNetworks(network: Record<string, UciSection>, client: UbusClient): Promise<Net[]> {
  return networksOf(network, await dumpWithUplink(client));
}
export function networksOf(network: Record<string, UciSection>, dump: InterfaceDump): Net[] {
  const out: Net[] = [];
  const add = (n: Net) => {
    if (n.name && isIpv4(n.ip) && n.prefix > 0 && n.prefix <= 32) out.push(n);
  };
  for (const i of dump.interface) {
    for (const a of i['ipv4-address']) {
      add({ name: text(i.interface), dev: text(i.l3_device), ip: text(a.address), prefix: Number(a.mask ?? 24) });
    }
  }
  for (const [name, s] of Object.entries(network)) {
    if (s['.type'] !== 'interface' || text(s.disabled) === '1') continue;
    const mask = text(s.netmask) || DEFAULT_NETMASK;
    for (const raw of words(s.ipaddr)) {
      const [ip = '', pfx] = raw.split('/');
      const prefix = pfx ? Number(pfx) : isNetmask(mask) ? maskToPrefix(mask) : 24;
      const dev = out.find((n) => n.name === name)?.dev ?? '';
      if (!out.some((n) => n.name === name && n.ip === ip && n.prefix === prefix)) add({ name, dev, ip, prefix });
    }
    // WireGuard keeps its own addresses in a list; a tunnel that is down counts too.
    for (const raw of text(s.proto) === 'wireguard' ? words(s.addresses) : []) {
      const [ip = '', pfx = '32'] = raw.split('/');
      if (!out.some((n) => n.name === name && n.ip === ip)) add({ name, dev: '', ip, prefix: Number(pfx) });
    }
  }
  return out;
}

/** Why this router cannot have `ip` with this netmask on one of its own interfaces, or ''. Both are valid by themselves. */
export function ownAddressProblem(ip: string, netmask: string): string {
  const first = Number(ip.trim().split('.')[0]);
  if (first === 0 || first === 127 || first >= 224) {
    return tr('address.notForARouter', '{ip} cannot be the address of a router', { ip: ip.trim() });
  }
  const own: Net = { name: '', dev: '', ip: ip.trim(), prefix: maskToPrefix(netmask) };
  if (isNetworkAddress(own.ip, own))
    return tr('address.isNetwork', '{ip} is the network address, not a device address', { ip: own.ip });
  if (isBroadcast(own.ip, own))
    return tr('address.isBroadcast', '{ip} is the broadcast address, not a device address', { ip: own.ip });
  return '';
}

/** Why `gateway` cannot be the next router for `ip`, or ''. A single address (/32) has its gateway outside by design. */
export function gatewayProblem(gateway: string, ip: string, netmask: string): string {
  const gw = gateway.trim();
  const own: Net = { name: '', dev: '', ip: ip.trim(), prefix: maskToPrefix(netmask) };
  if (gw === own.ip) return tr('address.gatewayIsOwn', 'The gateway address cannot be the same as the IP address');
  if (own.prefix === 32) return '';
  if (!inNet(gw, own) || isNetworkAddress(gw, own) || isBroadcast(gw, own)) {
    return tr('address.gatewayOutside', 'The gateway {gateway} is not a device address in {net}', {
      gateway: gw,
      net: netText(own)
    });
  }
  return '';
}

const badIp = () => tr('address.enterIpv4', 'Enter a valid IPv4 address');
export const isRouter = (ip: string) => tr('address.isThisRouter', '{ip} is the address of this router', { ip });

/**
 * Why `ip` cannot be the address of a device at home, or ''. Home is the LAN and every other network with a DHCP
 * server here (guests, IoT). `mac` is the device: an access point may keep its own address.
 */
export async function deviceAddressProblem(
  ip: string,
  mac = '',
  client: UbusClient = defaultUbusClient
): Promise<string> {
  if (!isIpv4(ip)) return badIp();
  const [network, dhcp, mesh] = await Promise.all([
    getUciConfig('network', client).catch(noUciIfMissing),
    getUciConfig('dhcp', client).catch(noUciIfMissing),
    // No flux-mesh on this router: no access points to protect.
    callChecked(MeshNodes, 'flux.mesh', 'nodes', { refresh: false }, { retries: 0 }, client).catch(() => ({
      nodes: []
    }))
  ]);
  const nets = await connectedNetworks(network, client);
  if (nets.some((n) => n.ip === ip)) return isRouter(ip);
  const node = mesh.nodes.find((n) => n.self !== true && text(n.ip) === ip);
  if (node && (!mac || text(node.mac).toUpperCase() !== mac.toUpperCase())) {
    return tr('address.isRouterNamed', '{ip} is the address of your router "{name}"', {
      ip,
      name: text(node.name) || text(node.hostname) || ip
    });
  }
  const served = new Set(['lan']);
  for (const s of Object.values(dhcp)) {
    if (s['.type'] === 'dhcp' && text(s.ignore) !== '1') served.add(text(s.interface));
  }
  const homeNets = nets.filter((n) => served.has(n.name));
  if (!homeNets.length) return ''; // no home network known here: nothing to compare with
  const net = homeNets.find((n) => inNet(ip, n));
  if (!net) return tr('address.outsideHome', '{ip} is outside your home network', { ip });
  if (isNetworkAddress(ip, net))
    return tr('address.isNetwork', '{ip} is the network address, not a device address', { ip });
  if (isBroadcast(ip, net))
    return tr('address.isBroadcast', '{ip} is the broadcast address, not a device address', { ip });
  return '';
}

/** Who else has `ip`: another reservation (not section `ownId`) or a running lease of another device. '' = free. */
export async function addressHolder(
  ip: string,
  mac: string,
  ownId: string | null,
  client: UbusClient = defaultUbusClient
): Promise<string> {
  const [dhcp, leases] = await Promise.all([
    getUciConfig('dhcp', client).catch(noUciIfMissing),
    callChecked(DhcpLeases, 'luci-rpc', 'getDHCPLeases', {}, {}, client).catch(() => ({ dhcp_leases: [] }))
  ]);
  for (const [id, s] of Object.entries(dhcp)) {
    if (s['.type'] === 'host' && id !== ownId && words(s.ip).includes(ip)) return text(s.name) || words(s.mac)[0] || id;
  }
  const own = new Set([mac.toUpperCase(), ...words(ownId ? dhcp[ownId]?.mac : '').map((m) => m.toUpperCase())]);
  const lease = leases.dhcp_leases.find(
    (l) =>
      text(l.ipaddr) === ip &&
      !own.has(text(l.macaddr).toUpperCase()) &&
      !(typeof l.expires === 'number' && l.expires <= 0)
  );
  if (!lease) return '';
  const name = text(lease.hostname);
  return name && name !== '*' ? name : text(lease.macaddr).toUpperCase();
}

const dotted = (n: number): string => [24, 16, 8, 0].map((b) => (n >>> b) & 255).join('.');
const netText = (n: Net): string => `${dotted(netOf(n.ip, n.prefix))}/${n.prefix}`;
/** IPv4 as address and prefix (no prefix: one address), null for IPv6, undefined for anything else. */
function range4(v: string): { ip: string; prefix: number } | null | undefined {
  if (isIpv4(v)) return { ip: v, prefix: 32 };
  if (isCidr4(v)) return { ip: v.split('/')[0]!, prefix: Number(v.split('/')[1]) };
  return isIpv6(v) || isCidr6(v) ? null : undefined;
}
const notARange = (v: string) => tr('address.notARange', '"{range}" is not an address or network', { range: v });

/** Why a new WireGuard server must not use this range, or '' (HW-69). */
export async function vpnServerProblem(range: string, client: UbusClient = defaultUbusClient): Promise<string> {
  if (!isCidr4(range)) {
    return tr('address.vpnNeedsPrefix', 'Enter the VPN subnet as an IPv4 address with a prefix, e.g. {example}', {
      example: WG_DEFAULT_SUBNET
    });
  }
  const own: Net = { name: '', dev: '', ip: range.split('/')[0]!, prefix: Number(range.split('/')[1]) };
  if (isNetworkAddress(own.ip, own)) {
    return tr('address.isNetwork', '{ip} is the network address, not a device address', { ip: own.ip });
  }
  if (isBroadcast(own.ip, own)) {
    return tr('address.isBroadcast', '{ip} is the broadcast address, not a device address', { ip: own.ip });
  }
  const nets = await connectedNetworks(await getUciConfig('network', client).catch(noUciIfMissing), client);
  const clash = nets.find((n) => inNet(n.ip, own) || inNet(own.ip, n));
  return clash
    ? tr('address.vpnOverlaps', '{range} overlaps your network "{name}" ({net}). Choose another range.', {
        range,
        name: clash.name,
        net: netText(clash)
      })
    : '';
}

/**
 * Why these ranges must not be sent into a tunnel, or '' (HW-69): each becomes a route, and one for a network this
 * router is on takes that network's place. A wider range (a full tunnel) is fine. `skip`: the tunnel itself, or
 * tunnels that may share a range.
 */
export async function tunnelRangeProblem(
  ranges: string[],
  skip: (iface: string) => boolean,
  client: UbusClient = defaultUbusClient
): Promise<string> {
  const nets = await connectedNetworks(await getUciConfig('network', client).catch(noUciIfMissing), client);
  for (const range of ranges) {
    const r = range4(range);
    if (r === undefined) return notARange(range);
    const clash = r && nets.find((n) => !skip(n.name) && r.prefix >= n.prefix && inNet(r.ip, n));
    if (clash) {
      return tr(
        'address.tunnelOverlaps',
        '{range} is part of your own network "{name}" ({net}), so it cannot go through the VPN. Use another range here or at the other end.',
        { range, name: clash.name, net: netText(clash) }
      );
    }
  }
  return '';
}
