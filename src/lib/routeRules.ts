// Which static routes may be written (HW-64, HW-76). Its own module: only Local Network needs it, while addressRules.ts is
// also loaded with the device panel on every page.
import { inNet, isBroadcast, isNetworkAddress, isRouter, netOf, networksOf, shared, text } from './addressRules';
import { tr } from './i18n';
import { InterfaceDump, callChecked, getUciConfig, noUciIfMissing, type UciSection } from './schemas';
import { defaultUbusClient, type UbusClient } from './ubus';
import { isIpv4, isNetmask, maskToPrefix } from './validate';

/**
 * The route that already leads to this network, or null (HW-76): the kernel uses one of two equal routes and the other
 * silently does nothing. Routes in the config count while they are down too; what runs adds those of VPNs and uplinks.
 * Another metric or routing table is a deliberate second way, as a backup.
 */
function routeTo(target: string, prefix: number, network: Record<string, UciSection>, dump: InterfaceDump) {
  const same = (ip: string, p: number) => isIpv4(ip) && p === prefix && netOf(ip, p) === netOf(target, prefix);
  for (const s of Object.values(network)) {
    if (s['.type'] !== 'route' || text(s.disabled) === '1' || Number(text(s.metric) || 0) !== 0) continue;
    if (!['', 'main', '254'].includes(text(s.table))) continue;
    const [ip = '', pfx] = text(s.target).split('/');
    const mask = text(s.netmask);
    if (same(ip, pfx ? Number(pfx) : isNetmask(mask) ? maskToPrefix(mask) : 32))
      return { iface: text(s.interface), via: text(s.gateway) };
  }
  for (const i of dump.interface) {
    const r = i.route.find((x) => same(text(x.target), Number(x.mask ?? 32)) && !Number(x.metric ?? 0));
    if (r) return { iface: text(i.interface), via: text(r.nexthop) };
  }
  return null;
}

/** Why this static route must not be written, or ''. `target` is the network address. */
export async function routeProblem(
  rt: { iface: string; target: string; netmask: string; gateway: string },
  client: UbusClient = defaultUbusClient
): Promise<string> {
  const network = await getUciConfig('network', client).catch(noUciIfMissing);
  const dump = await callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client);
  const nets = networksOf(network, dump);
  const prefix = maskToPrefix(rt.netmask);
  // Equal to or inside a connected network: it would take that network's place in the routing table.
  const own = nets.find((n) => prefix >= n.prefix && inNet(rt.target, n));
  if (own) {
    return tr(
      'address.routeOwnNetwork',
      'This router is already connected to that network through "{name}". A route for it could cut you off.',
      { name: own.name }
    );
  }
  const there = routeTo(rt.target, prefix, network, dump);
  if (there) {
    const net = `${rt.target}/${prefix}`;
    return there.via && there.via !== '0.0.0.0'
      ? tr('address.routeExists', 'There is already a route to {net}: through {via} on "{name}". Remove it first.', {
          net,
          via: there.via,
          name: there.iface
        })
      : tr('address.routeExistsOn', 'There is already a route to {net}: through "{name}".', { net, name: there.iface });
  }
  if (nets.some((n) => n.ip === rt.gateway)) return isRouter(rt.gateway);
  const dev = nets.find((n) => n.name === rt.iface)?.dev;
  const onIface = nets.filter((n) => n.name === rt.iface || (!!dev && n.dev === dev));
  // Down, or point to point (PPPoE): its network says nothing about the gateway.
  if (!onIface.some(shared)) return '';
  const usable = onIface.some(
    (n) => shared(n) && inNet(rt.gateway, n) && !isNetworkAddress(rt.gateway, n) && !isBroadcast(rt.gateway, n)
  );
  return usable
    ? ''
    : tr('address.gatewayUnreachable', 'The gateway {ip} is not on the network of "{name}"', {
        ip: rt.gateway,
        name: rt.iface
      });
}
