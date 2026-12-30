// The DMZ sends every port of the internet side to one device. fw4 works through the forwards in the order of the file:
// what stands behind the DMZ never gets a packet, and a port the router itself opens (a VPN server) goes to the device.
// So the order is: forwards, a "keep" entry for every port of the router (a redirect without a device: fw4 sends it to
// the router itself), the DMZ.
import type { UciSection } from './schemas';

type Values = Record<string, UciSection>;

const words = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : [];
const active = (s: UciSection) => s.enabled !== '0';

const inFileOrder = (values: Values): [string, UciSection][] =>
  Object.entries(values)
    .map(([id, s], i) => ({ id, s, at: typeof s['.index'] === 'number' ? s['.index'] : i }))
    .sort((a, b) => a.at - b.at)
    .map((e) => [e.id, e.s]);

export const isDmz = (id: string, s: UciSection): boolean =>
  s['.type'] === 'redirect' &&
  (id === 'dmz' || s.name === 'DMZ' || s.name === 'dmz' || (words(s.proto).includes('all') && !s.src_dport));

/** Every section in file order with the keep entries and the DMZ last, or null when it is there already (or there is none). */
export function orderWithDmzLast(values: Values): string[] | null {
  const ids = inFileOrder(values).map(([id]) => id);
  const redirects = ids.filter((id) => values[id]?.['.type'] === 'redirect');
  const dmz = redirects.filter((id) => isDmz(id, values[id]!));
  const last = [...redirects.filter(isKeep), ...dmz];
  if (!dmz.length || redirects.slice(-last.length).every((id, i) => id === last[i])) return null;
  return [...ids.filter((id) => !last.includes(id)), ...last];
}

/** Active forwards that never work, because the DMZ stands before them. */
export function forwardsBehindDmz(values: Values): string[] {
  const list = inFileOrder(values).filter(([, s]) => s['.type'] === 'redirect' && active(s));
  const at = list.findIndex(([id, s]) => isDmz(id, s));
  return at < 0
    ? []
    : list
        .slice(at + 1)
        .filter(([id, s]) => !isDmz(id, s) && !isKeep(id))
        .map(([id]) => id);
}

export interface RouterPort {
  name: string;
  port: string;
  proto: string[];
}

/** Answers a device never gives: the router's own address lease. */
const OWN_LEASE = ['68', '546'];

/** Ports the router itself opens to the internet (IPv4), such as a VPN server or its own web page. */
export function routerPorts(values: Values, wanZone: string): RouterPort[] {
  return Object.values(values)
    .filter(
      (s) =>
        s['.type'] === 'rule' &&
        active(s) &&
        s.src === wanZone &&
        !s.dest &&
        String(s.target ?? '').toUpperCase() === 'ACCEPT' &&
        s.family !== 'ipv6'
    )
    .flatMap((s) => {
      const proto = words(s.proto).map((p) => p.toLowerCase());
      const both = !proto.length || proto.some((p) => p === 'all' || p === 'any' || p === 'tcpudp');
      return words(s.dest_port)
        .filter((port) => !OWN_LEASE.includes(port))
        .map((port) => ({ name: String(s.name ?? ''), port, proto: both ? ['tcp', 'udp'] : proto }));
    });
}

const KEEP = 'dmz_keep_';
export const isKeep = (id: string): boolean => id.startsWith(KEEP);
const hasDmz = (values: Values) => Object.entries(values).some(([id, s]) => isDmz(id, s) && active(s));

/** The keep entries that must stand before the DMZ, by section name; none without a DMZ. */
function keepEntries(values: Values, wanZone: string): Record<string, Record<string, unknown>> {
  const out: Record<string, { name: string; proto: string[] } & Record<string, unknown>> = {};
  for (const p of hasDmz(values) ? routerPorts(values, wanZone) : []) {
    const id = KEEP + p.port.replace(/\D/g, '_');
    const proto = [...new Set([...(out[id]?.proto ?? []), ...p.proto])].sort();
    const name = out[id]?.name ?? `Router: ${p.name || p.port}`;
    out[id] = { name, src: wanZone, src_dport: p.port, proto, target: 'DNAT', family: 'ipv4', reflection: '0' };
  }
  return out;
}
const sameEntry = (s: UciSection | undefined, want: Record<string, unknown>) =>
  Boolean(s) && Object.entries(want).every(([k, v]) => String(s![k]) === String(v));

/** What to write so that the keep entries are right. */
export function keepChanges(values: Values, wanZone: string) {
  const want = keepEntries(values, wanZone);
  return {
    drop: Object.keys(values).filter((id) => isKeep(id) && !want[id]),
    write: Object.entries(want)
      .filter(([id, v]) => !sameEntry(values[id], v))
      .map(([id, v]) => ({ id, values: v, isNew: !values[id] }))
  };
}

/** Ports of the router that the DMZ takes now (a DMZ made in LuCI or by an older Flux). */
export function portsLost(values: Values, wanZone: string): RouterPort[] {
  const list = inFileOrder(values).filter(([, s]) => s['.type'] === 'redirect' && active(s));
  const at = list.findIndex(([id, s]) => isDmz(id, s));
  if (at < 0) return [];
  // A forward of the user that stands before the DMZ has taken its port on purpose.
  const kept = (p: RouterPort) =>
    list.slice(0, at).some(([, s]) => {
      const proto = words(s.proto).join(' ') || 'tcp udp';
      return s.src_dport && routerPortTaken([p], String(s.src_dport), proto);
    });
  return routerPorts(values, wanZone).filter((p) => !kept(p));
}

export const portSpan = (p: string): [number, number] => {
  const [a = '', b] = p.trim().split(/[-:]/);
  return [Number(a), Number(b ?? a)];
};

/** The router's own open port that a forward of `port` would take over, or null. */
export function routerPortTaken(ports: RouterPort[], port: string, proto: string): RouterPort | null {
  const [from, to] = portSpan(port);
  const wanted = proto === 'all' ? ['tcp', 'udp'] : proto.split(' ');
  return (
    ports.find((p) => {
      const [a, b] = portSpan(p.port);
      return a <= to && b >= from && p.proto.some((x) => wanted.includes(x));
    }) ?? null
  );
}
export const routerPortLabel = (p: RouterPort): string => (p.name ? `${p.name} (${p.port})` : p.port);
