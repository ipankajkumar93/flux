// HW-110: a firewall that refuses this browser cannot be noticed afterwards. The router lets open connections live
// on, so the page still gets answers and Keep would confirm a change that no new connection survives. A zone policy
// like that is refused before anything is written.
import { zoneCarriesManagement } from './accessMapFix';
import type { FwZone } from './firewall';
import { tr } from './i18n';
import { getUciConfig, type UciSection } from './schemas';
import { defaultUbusClient, type UbusClient } from './ubus';

/** A rule with any other option (address, device, time, limit) does not let everybody of the zone in. */
const PLAIN = new Set(['name', 'src', 'proto', 'dest_port', 'target', 'enabled', 'family', 'flux_label']);
const words = (v: unknown) => (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/\s+/)).filter(Boolean);

function covers(ports: string[], port: number): boolean {
  return ports.some((p) => {
    const [from, to = from] = p.split(/[-:]/).map(Number);
    return port >= from! && port <= to!;
  });
}

/** Does a rule of this router let every device of `zone` open the page on `port`? */
export function pageAllowed(firewall: Record<string, UciSection>, zone: string, port: number): boolean {
  const rules = Object.values(firewall)
    .filter((s) => s['.type'] === 'rule' && s.enabled !== '0' && s.src === zone && !s.dest)
    .sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0));
  for (const r of rules) {
    const ports = words(r.dest_port);
    const proto = words(r.proto ?? 'tcp udp');
    if (!proto.some((p) => ['tcp', 'tcpudp', 'all', 'any', '*'].includes(p)) || r.family === 'ipv6') continue;
    if (ports.length && !covers(ports, port)) continue;
    if (r.target !== 'ACCEPT') return false;
    if (Object.keys(r).every((k) => k.startsWith('.') || PLAIN.has(k))) return true;
  }
  return false;
}

const pagePort = (l: Pick<Location, 'port' | 'protocol'>) => Number(l.port) || (l.protocol === 'https:' ? 443 : 80);

/** Why this zone policy cannot be applied from here, or null. */
export async function zoneLockout(
  z: FwZone,
  client: UbusClient = defaultUbusClient,
  at: Pick<Location, 'hostname' | 'port' | 'protocol'> = location
): Promise<string | null> {
  if (z.input === 'ACCEPT') return null;
  const firewall = await getUciConfig('firewall', client);
  const section = firewall[z.id];
  if (!section) return null;
  const path = await zoneCarriesManagement(section, at.hostname, client);
  // By name it is not known which network this browser is on: the main network is taken for it.
  if (path === 'no' || (path === 'unknown' && !z.networks.includes('lan'))) return null;
  if (pageAllowed(firewall, z.name, pagePort(at))) return null;
  return tr(
    'firewallLockout.zone',
    'Not applied: you are connected through "{zone}". With incoming traffic refused, no device there could open Flux, LuCI or SSH any more. First add a rule that accepts TCP port {port} from "{zone}" to the router.',
    { zone: z.name, port: String(pagePort(at)) }
  );
}
