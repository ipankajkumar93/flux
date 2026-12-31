// HW-110: a firewall that refuses this browser cannot be noticed afterwards. The router lets open connections live
// on, so the page still gets answers and Keep would confirm a change that no new connection survives. A zone policy
// or plain rule that shuts out the browser's management zone is refused before anything is written.
import { zoneCarriesManagement } from './accessMapFix';
import { fullSectionOrder, type FwRule, type FwZone, spaced } from './firewall';
import { tr } from './i18n';
import { loadInterfaces } from './lan';
import { isSameSubnet } from './mgmtGuard';
import { getUciConfig, type UciSection } from './schemas';
import { defaultUbusClient, type UbusClient } from './ubus';
import { prefixToMask } from './validate';

/** A rule with any other option (address, device, time, limit) does not affect everybody of the zone. */
const PLAIN = new Set(['name', 'src', 'proto', 'dest_port', 'target', 'enabled', 'family', 'flux_label']);
const words = (v: unknown) => (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/\s+/)).filter(Boolean);

function covers(ports: string[], port: number): boolean {
  return ports.some((p) => {
    const [from, to = from] = p.split(/[-:]/).map(Number);
    return port >= from! && port <= to!;
  });
}

/** Does this rule hold for every device? Also when its source is a whole network of this router (192.168.1.0/24). */
function everybody(r: UciSection, nets: string[]): boolean {
  if (!Object.keys(r).every((k) => k.startsWith('.') || k === 'src_ip' || PLAIN.has(k))) return false;
  const from = words(r.src_ip);
  return (
    !from.length ||
    from.some((entry) => {
      const [ip = '', prefix = '32'] = entry.split('/');
      return nets.some((net) => {
        const [addr = '', own = '32'] = net.split('/');
        return +prefix < 32 && +prefix <= +own && isSameSubnet(addr, prefixToMask(+prefix), ip);
      });
    })
  );
}

/** fw4 puts the rules of "any zone" before those of the zone itself. */
const anyZone = (s: UciSection) => s.src === '*';

/** Does the router accept TCP `port` from every device of `zone` under `zoneInput` policy? */
export function zoneAllowsPage(
  firewall: Record<string, UciSection>,
  zone: string,
  zoneInput: string,
  port: number,
  nets: string[] = []
): boolean {
  // Without `src` a rule is about what the router itself sends, with `dest` about what passes through it (fw4 parse_rule).
  const rules = Object.values(firewall)
    .filter((s) => s['.type'] === 'rule' && s.enabled !== '0' && !s.dest && (s.src === zone || anyZone(s)))
    .sort((a, b) => Number(anyZone(b)) - Number(anyZone(a)) || (a['.index'] ?? 0) - (b['.index'] ?? 0));
  for (const r of rules) {
    const ports = words(r.dest_port);
    const proto = words(r.proto ?? 'tcp udp');
    if (!proto.some((p) => ['tcp', 'tcpudp', 'all', 'any', '*'].includes(p)) || r.family === 'ipv6') continue;
    if (ports.length && !covers(ports, port)) continue;
    if (!everybody(r, nets)) continue;
    // No target, MARK, DSCP and the like decide nothing.
    const target = String(r.target ?? '').toUpperCase();
    if (target === 'ACCEPT') return true;
    if (target === 'DROP' || target === 'REJECT') return false;
  }
  return zoneInput.toUpperCase() === 'ACCEPT';
}

/** Does a rule of this router let every device of `zone` open the page on `port`? */
export function pageAllowed(
  firewall: Record<string, UciSection>,
  zone: string,
  port: number,
  nets: string[] = []
): boolean {
  return zoneAllowsPage(firewall, zone, 'REJECT', port, nets);
}

/** The router's own IPv4 addresses with their prefix. */
const ownNets = async (client: UbusClient) => (await loadInterfaces(client)).flatMap((i) => i.ipv4);

const pagePort = (l: Pick<Location, 'port' | 'protocol'>) => Number(l.port) || (l.protocol === 'https:' ? 443 : 80);

function lockoutMessage(zone: string, port: number): string {
  return tr(
    'firewallLockout.zone',
    'Not applied: you are connected through "{zone}". With incoming traffic refused, no device there could open Flux, LuCI or SSH any more. First add a rule that accepts TCP port {port} from "{zone}" to the router.',
    { zone, port: String(port) }
  );
}

/** Options the rule form writes; any other option of a stored rule (time, limit, set...) stays as it is. */
const FORM = ['name', 'src', 'dest', 'proto', 'dest_port', 'target', 'enabled', 'src_mac', 'src_ip', 'src_port'];

function ruleToSection(r: Omit<FwRule, 'id'>, index: number, stored: UciSection = {} as UciSection): UciSection {
  const kept = Object.fromEntries(Object.entries(stored).filter(([k]) => !FORM.includes(k)));
  const s: UciSection = {
    ...kept,
    '.type': 'rule',
    '.index': index,
    name: r.name,
    src: r.src,
    target: r.target,
    enabled: r.enabled ? '1' : '0'
  };
  if (r.dest) s.dest = r.dest;
  if (r.proto && r.proto !== 'all' && r.proto !== 'any') s.proto = r.proto;
  if (r.destPort.trim()) s.dest_port = spaced(r.destPort);
  if (r.srcMac.trim()) s.src_mac = spaced(r.srcMac);
  if (r.srcIp.trim()) s.src_ip = spaced(r.srcIp);
  if (r.srcPort.trim()) s.src_port = spaced(r.srcPort);
  return s;
}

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
  if (pageAllowed(firewall, z.name, pagePort(at), await ownNets(client))) return null;
  return lockoutMessage(z.name, pagePort(at));
}

/**
 * Why adding, editing, toggling or deleting this firewall rule would shut out this browser's management zone, or null.
 * Pass `next: null` when deleting `editId`.
 */
export async function ruleLockout(
  next: Omit<FwRule, 'id'> | null,
  editId: string | null,
  client: UbusClient = defaultUbusClient,
  at: Pick<Location, 'hostname' | 'port' | 'protocol'> = location
): Promise<string | null> {
  const firewall = await getUciConfig('firewall', client);
  const after: Record<string, UciSection> = { ...firewall };
  if (next === null) {
    if (!editId || !after[editId]) return null;
    delete after[editId];
  } else if (editId) {
    const prev = firewall[editId];
    const index = prev?.['.index'] ?? Object.keys(firewall).length;
    after[editId] = ruleToSection(next, index, prev);
  } else {
    const maxIdx = Object.values(firewall).reduce((m, s) => Math.max(m, s['.index'] ?? 0), -1);
    after.__flux_candidate__ = ruleToSection(next, maxIdx + 1);
  }

  return shutsOut(firewall, after, client, at);
}

/** The same check for a new order of the rules: a block that moves above the rule that lets this browser in. */
export async function orderLockout(
  ids: string[],
  client: UbusClient = defaultUbusClient,
  at: Pick<Location, 'hostname' | 'port' | 'protocol'> = location
): Promise<string | null> {
  const firewall = await getUciConfig('firewall', client);
  const after = Object.fromEntries(
    fullSectionOrder(firewall, ids).map((id, i) => [id, { ...firewall[id], '.index': i } as UciSection])
  );
  return shutsOut(firewall, after, client, at);
}

/** Why `after` takes the page away from a zone this browser may be in and that has it now, or null. */
async function shutsOut(
  now: Record<string, UciSection>,
  after: Record<string, UciSection>,
  client: UbusClient,
  at: Pick<Location, 'hostname' | 'port' | 'protocol'>
): Promise<string | null> {
  const port = pagePort(at);
  const nets = await ownNets(client);
  for (const zone of Object.values(now)) {
    const name = String(zone.name ?? '');
    if (zone['.type'] !== 'zone' || !name) continue;
    const input = String(zone.input ?? 'REJECT');
    if (!zoneAllowsPage(now, name, input, port, nets) || zoneAllowsPage(after, name, input, port, nets)) continue;
    const path = await zoneCarriesManagement(zone, at.hostname, client);
    if (path === 'yes' || (path === 'unknown' && words(zone.network).includes('lan'))) return lockoutMessage(name, port);
  }
  return null;
}
