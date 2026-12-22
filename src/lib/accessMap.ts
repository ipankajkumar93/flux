// Access Map (TO_DO item 9, read side): from the firewall settings, work out what each network can
// reach (other networks, the router, the internet) and what can reach it, with the rules, port
// forwards and Wi-Fi isolation that make exceptions. Pure model + one loader; nothing is written.
//
// fw4 semantics modelled; VERIFIED against real packets on OpenWrt 25.12.6 for the cases in
// scripts/test/fw-expect.txt (scripts/test/fw-checks.sh + tests/access-map-packets.test.ts, U-TD8b):
// - Between two zones: rules (in order) first, then a `forwarding` src→dest accepts, else the
//   global `defaults.forward` policy. Between networks of one zone: the zone's `forward` policy.
// - To the router: rules without `dest` (in order), then the zone's `input` policy.
// - Port forwards (`redirect` DNAT) open internet → zone for their ports only.
// - A rule without `proto` matches TCP and UDP (fw4 default), so it counts as a full match here.
// Shown for IPv4 and IPv6 together; family-specific rules appear as exceptions.
import { defaultUbusClient, type UbusClient } from './ubus';
import { getUciConfig, uciList, uciStr, type UciSection } from './schemas';
import { parseFirewallBase, type FwZone } from './firewall';
import { tr } from './i18n';

export const ROUTER = '@router';
export const INTERNET = '@internet';

export type Because = 'forwarding' | 'default-policy' | 'zone-input' | 'zone-forward' | 'rule' | 'no-wan';

export interface AccessException {
  id: string;
  name: string;
  allow: boolean;
  kind: 'rule' | 'port-forward' | 'dmz';
  /** Short technical description of what the exception matches. */
  what: string;
}

export interface AccessPath {
  from: string;
  to: string;
  allowed: boolean;
  because: Because;
  /** Rule name when `because` is 'rule'. */
  ref?: string;
  /** Only exceptions that change the outcome for some traffic. */
  exceptions: AccessException[];
}

export interface WifiNet {
  ssid: string;
  isolate: boolean;
}

export interface ZoneInfo {
  name: string;
  networks: string[];
  wifi: WifiNet[];
}

export interface AccessMap {
  /** Internal (non-internet) zones. */
  zones: ZoneInfo[];
  wanZones: string[];
  paths: AccessPath[];
  /** What the map cannot see (custom includes, packages that add their own rules). */
  unseen: string[];
}

const truthy = (v: unknown) => v === '1' || v === 1 || v === true || v === 'true' || v === 'on' || v === 'yes';
const enabled = (s: UciSection) => s.enabled !== '0' && s.enabled !== 0 && s.enabled !== false;
const policyAllows = (p: string) => p.toUpperCase() === 'ACCEPT';
const TARGETS = new Set(['ACCEPT', 'REJECT', 'DROP']);
const TIME_KEYS = ['start_time', 'stop_time', 'start_date', 'stop_date', 'weekdays', 'monthdays'];

interface Rule {
  id: string;
  name: string;
  src: string;
  dest: string | null;
  allow: boolean;
  partial: boolean;
  what: string;
}

/** Sections in UCI order (`.index` when present, else the order the router sent them). */
function ordered(values: Record<string, UciSection>): [string, UciSection][] {
  return Object.entries(values)
    .map((e, i) => ({ e, k: typeof e[1]['.index'] === 'number' ? e[1]['.index'] : i }))
    .sort((a, b) => a.k - b.k)
    .map((x) => x.e);
}

function protoText(s: UciSection): string {
  const p = uciList(s, 'proto').map((x) => x.toLowerCase());
  if (!p.length || p.includes('all') || p.includes('any')) return '';
  if (p.length === 2 && p.includes('tcp') && p.includes('udp')) return '';
  return p.join('/');
}

function describe(s: UciSection, destPortKey: 'dest_port' | 'src_dport'): string {
  const parts: string[] = [];
  const proto = protoText(s);
  const port = uciStr(s, destPortKey);
  if (proto || port) parts.push([proto, port].filter(Boolean).join(' '));
  const srcIp = uciList(s, 'src_ip').join(', ');
  const srcMac = uciList(s, 'src_mac').join(', ');
  const srcPort = uciStr(s, 'src_port');
  const destIp = uciList(s, 'dest_ip').join(', ');
  if (srcIp || srcMac)
    parts.push(tr('accessmap.from', 'from {who}', { who: [srcIp, srcMac].filter(Boolean).join(', ') }));
  if (srcPort) parts.push(tr('accessmap.srcPort', 'source port {p}', { p: srcPort }));
  if (destIp) parts.push(tr('accessmap.to', 'to {who}', { who: destIp }));
  const fam = uciStr(s, 'family').toLowerCase();
  if (fam === 'ipv4') parts.push(tr('accessmap.ipv4Only', 'IPv4 only'));
  if (fam === 'ipv6') parts.push(tr('accessmap.ipv6Only', 'IPv6 only'));
  if (uciList(s, 'icmp_type').length)
    parts.push(tr('accessmap.icmpTypes', 'ICMP {t}', { t: uciList(s, 'icmp_type').join(', ') }));
  if (TIME_KEYS.some((k) => s[k] != null)) parts.push(tr('accessmap.atTimes', 'at set times'));
  return parts.join(' · ') || tr('accessmap.everything', 'all traffic');
}

function parseRules(values: Record<string, UciSection>): Rule[] {
  const out: Rule[] = [];
  for (const [id, s] of ordered(values)) {
    if (s['.type'] !== 'rule' || !enabled(s)) continue;
    const target = uciStr(s, 'target').toUpperCase() || 'ACCEPT';
    const src = uciStr(s, 'src');
    if (!TARGETS.has(target) || !src) continue; // no src = router's own output traffic
    const fam = uciStr(s, 'family').toLowerCase();
    const partial =
      protoText(s) !== '' ||
      ['dest_port', 'src_port', 'src_ip', 'src_mac', 'dest_ip', 'icmp_type'].some((k) => uciList(s, k).length > 0) ||
      fam === 'ipv4' ||
      fam === 'ipv6' ||
      TIME_KEYS.some((k) => s[k] != null);
    out.push({
      id,
      name: uciStr(s, 'name') || id,
      src,
      dest: uciStr(s, 'dest') || null,
      allow: target === 'ACCEPT',
      partial,
      what: describe(s, 'dest_port')
    });
  }
  return out;
}

const matches = (want: string, got: string | null) => got === '*' || got === want;

/** Walks the rules for one direction; a full-match rule decides, partial ones before it are exceptions. */
function decide(
  rules: Rule[],
  from: string,
  to: string | null,
  base: { allowed: boolean; because: Because },
  extra: AccessException[] = []
): Omit<AccessPath, 'from' | 'to'> {
  const exc: AccessException[] = [...extra];
  let result: Omit<AccessPath, 'from' | 'to' | 'exceptions'> = base;
  for (const r of rules) {
    if (!matches(from, r.src)) continue;
    if (to === null ? r.dest !== null : !matches(to, r.dest)) continue;
    if (r.partial) {
      exc.push({ id: r.id, name: r.name, allow: r.allow, kind: 'rule', what: r.what });
      continue;
    }
    result = { allowed: r.allow, because: 'rule', ref: r.name };
    break;
  }
  return { ...result, exceptions: exc.filter((e) => e.allow !== result.allowed) };
}

function wifiByNetwork(wireless: Record<string, UciSection>): Map<string, WifiNet[]> {
  const m = new Map<string, WifiNet[]>();
  for (const [, s] of ordered(wireless)) {
    if (s['.type'] !== 'wifi-iface' || truthy(s.disabled)) continue;
    const mode = uciStr(s, 'mode') || 'ap';
    if (mode !== 'ap') continue;
    for (const net of uciList(s, 'network')) {
      const list = m.get(net) ?? [];
      list.push({ ssid: uciStr(s, 'ssid'), isolate: truthy(s.isolate) });
      m.set(net, list);
    }
  }
  return m;
}

/** The internet side: a masquerading zone, or one named `wan`. */
const isWanZone = (z: FwZone) => z.masq || z.name === 'wan';

export function buildAccessMap(
  fw: Record<string, UciSection>,
  wireless: Record<string, UciSection> = {},
  extraPackages: string[] = []
): AccessMap {
  const base = parseFirewallBase(fw);
  const defaultsRaw = Object.values(fw).find((s) => s['.type'] === 'defaults');
  const defaultForward = policyAllows(uciStr(defaultsRaw, 'forward') || 'REJECT');
  const rules = parseRules(fw);
  const forwards = ordered(fw)
    .filter(([, s]) => s['.type'] === 'forwarding' && enabled(s))
    .map(([, s]) => ({ src: uciStr(s, 'src'), dest: uciStr(s, 'dest') }));
  const fwdExists = (a: string, b: string) => forwards.some((f) => f.src === a && f.dest === b);

  const wanZones = base.zones.filter(isWanZone).map((z) => z.name);
  const internal = base.zones.filter((z) => !wanZones.includes(z.name));
  const wifi = wifiByNetwork(wireless);
  const zones: ZoneInfo[] = internal.map((z) => ({
    name: z.name,
    networks: z.networks,
    wifi: z.networks.flatMap((n) => wifi.get(n) ?? [])
  }));

  const paths: AccessPath[] = [];
  const between = (a: string, b: string) =>
    decide(
      rules,
      a,
      b,
      fwdExists(a, b)
        ? { allowed: true, because: 'forwarding' }
        : { allowed: defaultForward, because: 'default-policy' }
    );

  // Port forwards and DMZ: internet → the zone they point at.
  const redirects = new Map<string, AccessException[]>();
  for (const [id, s] of ordered(fw)) {
    if (s['.type'] !== 'redirect' || !enabled(s)) continue;
    if ((uciStr(s, 'target') || 'DNAT').toUpperCase() !== 'DNAT' || !wanZones.includes(uciStr(s, 'src'))) continue;
    // fw4 finds the zone from dest_ip when `dest` is unset; Flux always sets it, so the first internal zone is a fallback.
    const dest = uciStr(s, 'dest') || internal[0]?.name || '';
    const dmz = !uciStr(s, 'src_dport') && protoText(s) === '' && uciList(s, 'proto').some((p) => p === 'all');
    const list = redirects.get(dest) ?? [];
    list.push({
      id,
      name: uciStr(s, 'name') || id,
      allow: true,
      kind: dmz ? 'dmz' : 'port-forward',
      what: dmz ? tr('accessmap.dmzWhat', 'everything to {ip}', { ip: uciStr(s, 'dest_ip') }) : describe(s, 'src_dport')
    });
    redirects.set(dest, list);
  }

  for (const z of internal) {
    paths.push({
      from: z.name,
      to: ROUTER,
      ...decide(rules, z.name, null, { allowed: policyAllows(z.input), because: 'zone-input' })
    });
    if (wanZones.length) {
      const viaWan = wanZones.map((w) => between(z.name, w));
      paths.push({ from: z.name, to: INTERNET, ...(viaWan.find((p) => p.allowed) ?? viaWan[0]!) });
      const inbound = wanZones.map((w) =>
        decide(
          rules,
          w,
          z.name,
          fwdExists(w, z.name)
            ? { allowed: true, because: 'forwarding' }
            : { allowed: defaultForward, because: 'default-policy' },
          redirects.get(z.name) ?? []
        )
      );
      paths.push({ from: INTERNET, to: z.name, ...(inbound.find((p) => p.allowed) ?? inbound[0]!) });
    } else {
      paths.push({ from: z.name, to: INTERNET, allowed: false, because: 'no-wan', exceptions: [] });
    }
    for (const y of internal) if (y !== z) paths.push({ from: z.name, to: y.name, ...between(z.name, y.name) });
    if (z.networks.length > 1)
      paths.push({
        from: z.name,
        to: z.name,
        ...decide(rules, z.name, z.name, { allowed: policyAllows(z.forward), because: 'zone-forward' })
      });
  }
  const wan0 = base.zones.find((z) => z.name === wanZones[0]);
  if (wan0)
    paths.push({
      from: INTERNET,
      to: ROUTER,
      ...decide(rules, wan0.name, null, { allowed: policyAllows(wan0.input), because: 'zone-input' })
    });

  const unseen: string[] = [];
  for (const [, s] of ordered(fw)) {
    if (s['.type'] === 'include' && enabled(s))
      unseen.push(
        tr('accessmap.unseenInclude', 'Custom firewall include: {path}', {
          path: uciStr(s, 'path') || uciStr(s, 'type') || '?'
        })
      );
  }
  for (const p of extraPackages) unseen.push(tr('accessmap.unseenPackage', '{pkg} adds its own rules', { pkg: p }));
  unseen.push(
    tr(
      'accessmap.unseenNftablesD',
      'Files in /etc/nftables.d and rules other services add while running are not shown.'
    )
  );
  return { zones, wanZones, paths, unseen };
}

export function pathBetween(map: AccessMap, from: string, to: string): AccessPath | undefined {
  return map.paths.find((p) => p.from === from && p.to === to);
}

/** Can traffic get through at all (fully, or for some ports/hosts)? */
export const reachesAtAll = (p: AccessPath | undefined): boolean =>
  !!p && (p.allowed || p.exceptions.some((e) => e.allow));

// ---- purposes: what a network is for, and the checks that follow from it -------------------------
export type Purpose = 'trusted' | 'guests' | 'smart-home' | 'kids' | 'servers';
export const PURPOSES: readonly Purpose[] = ['trusted', 'guests', 'smart-home', 'kids', 'servers'];

export type MismatchCode =
  'open-from-internet' | 'reaches-other' | 'reaches-router' | 'no-isolation' | 'no-internet' | 'forwards-in';
export interface Mismatch {
  zone: string;
  code: MismatchCode;
  severity: 'warn' | 'crit';
  /** The other zone for 'reaches-other', the SSID for 'no-isolation'. */
  other?: string;
}

const ISOLATED: ReadonlySet<Purpose> = new Set(['guests', 'smart-home']);

/** Checks one zone against its purpose. Zones without a purpose count as trusted for others' checks. */
export function checkPurpose(map: AccessMap, zone: string, purposes: Record<string, Purpose | undefined>): Mismatch[] {
  const purpose = purposes[zone];
  if (!purpose) return [];
  const out: Mismatch[] = [];
  const inbound = pathBetween(map, INTERNET, zone);
  if (inbound?.allowed) out.push({ zone, code: 'open-from-internet', severity: 'crit' });
  if (purpose === 'guests' && inbound?.exceptions.some((e) => e.allow))
    out.push({ zone, code: 'forwards-in', severity: 'warn' });
  if (purpose !== 'servers' && !reachesAtAll(pathBetween(map, zone, INTERNET)))
    out.push({ zone, code: 'no-internet', severity: 'warn' });
  if (ISOLATED.has(purpose) || purpose === 'servers') {
    for (const z of map.zones) {
      if (z.name === zone) continue;
      const otherPurpose = purposes[z.name] ?? 'trusted';
      if (purpose === 'servers' && otherPurpose !== 'trusted' && otherPurpose !== 'kids') continue;
      if (reachesAtAll(pathBetween(map, zone, z.name)))
        out.push({ zone, code: 'reaches-other', severity: purpose === 'guests' ? 'crit' : 'warn', other: z.name });
    }
  }
  if (ISOLATED.has(purpose) && pathBetween(map, zone, ROUTER)?.allowed)
    out.push({ zone, code: 'reaches-router', severity: 'warn' });
  if (purpose === 'guests') {
    for (const w of map.zones.find((z) => z.name === zone)?.wifi ?? [])
      if (!w.isolate) out.push({ zone, code: 'no-isolation', severity: 'warn', other: w.ssid });
  }
  return out;
}

// ---- loader ---------------------------------------------------------------------------------------
/** Packages known to add firewall rules of their own, by their UCI config name. */
const RULE_PACKAGES: readonly { config: string; label: string }[] = [
  { config: 'banip', label: 'banIP' },
  { config: 'pbr', label: 'Policy-based routing (pbr)' },
  { config: 'mwan3', label: 'Multi-WAN (mwan3)' }
];

export async function loadAccessMap(client: UbusClient = defaultUbusClient): Promise<AccessMap> {
  const [fw, wireless, ...pkgs] = await Promise.all([
    getUciConfig('firewall', client),
    getUciConfig('wireless', client).catch(() => ({}) as Record<string, UciSection>),
    ...RULE_PACKAGES.map((p) =>
      getUciConfig(p.config, client)
        .then((v) => (Object.keys(v).length ? p.label : null))
        .catch(() => null)
    )
  ]);
  return buildAccessMap(
    fw,
    wireless,
    pkgs.filter((p): p is string => p !== null)
  );
}
