// Firewall zones, defaults (flow offloading), port forwarding, traffic rules & DMZ (fw4/nftables).
import { defaultUbusClient, firewallApply, type UbusClient } from './ubus';
import { resolveWanSection } from './wan';

const truthy = (v: unknown) => v === '1' || v === 1 || v === true;
function toArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

export type Policy = 'ACCEPT' | 'REJECT' | 'DROP';

export interface FwDefaults {
  id: string;
  synFlood: boolean;
  dropInvalid: boolean;
  flowOffload: boolean;
  hwOffload: boolean;
}

export interface FwZone {
  id: string;
  name: string;
  input: Policy;
  output: Policy;
  forward: Policy;
  masq: boolean;
  networks: string[];
}
export interface FwForward { id: string; src: string; dest: string; }

export async function loadFirewall(
  client: UbusClient = defaultUbusClient
): Promise<{ defaults: FwDefaults | null; zones: FwZone[]; forwards: FwForward[] }> {
  const r = await client.call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  let defaults: FwDefaults | null = null;
  const zones: FwZone[] = [];
  const forwards: FwForward[] = [];
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] === 'defaults') {
      defaults = {
        id,
        // `synflood_protect` is what Flux writes; `syn_flood` is the older alias (C-68).
        synFlood: truthy(s.synflood_protect ?? s.syn_flood ?? '1'),
        dropInvalid: truthy(s.drop_invalid),
        flowOffload: truthy(s.flow_offloading),
        hwOffload: truthy(s.flow_offloading_hw)
      };
    } else if (s?.['.type'] === 'zone') {
      zones.push({
        id,
        name: s.name ?? id,
        input: (s.input ?? 'ACCEPT') as Policy,
        output: (s.output ?? 'ACCEPT') as Policy,
        forward: (s.forward ?? 'REJECT') as Policy,
        masq: truthy(s.masq),
        networks: toArr(s.network)
      });
    } else if (s?.['.type'] === 'forwarding') {
      forwards.push({ id, src: s.src ?? '', dest: s.dest ?? '' });
    }
  }
  return { defaults, zones, forwards };
}

export async function saveDefaults(d: FwDefaults, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciSet('firewall', d.id, {
    synflood_protect: d.synFlood ? '1' : '0',
    drop_invalid: d.dropInvalid ? '1' : '0',
    flow_offloading: d.flowOffload ? '1' : '0',
    flow_offloading_hw: d.flowOffload && d.hwOffload ? '1' : '0'
  });
  await client.uciDelete('firewall', d.id, 'syn_flood'); // one value, not two that can disagree
  await firewallApply(false, 120, client);
}

export async function saveZone(z: FwZone, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciSet('firewall', z.id, {
    input: z.input,
    output: z.output,
    forward: z.forward,
    masq: z.masq ? '1' : '0'
  });
  await firewallApply(true, 120, client);
}

export async function addForwarding(src: string, dest: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciAdd('firewall', 'forwarding', undefined, { src, dest });
  await firewallApply(true, 120, client);
}

export async function deleteForwarding(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciDelete('firewall', id);
  await firewallApply(true, 120, client);
}

function pickZoneForNetwork(fwValues: Record<string, any>, targets: string[], fallback: string): string {
  const zones = Object.values<any>(fwValues).filter((s) => s?.['.type'] === 'zone');
  for (const t of targets) {
    const byNet = zones.find((z) => toArr(z.network).includes(t));
    if (byNet?.name) return String(byNet.name);
  }
  const byName = zones.find((z) => targets.includes(String(z.name ?? '')));
  if (byName?.name) return String(byName.name);
  if (fallback === 'wan') {
    const masqZone = zones.find((z) => truthy(z.masq) && String(z.name ?? '') !== 'lan');
    if (masqZone?.name) return String(masqZone.name);
  }
  return fallback;
}

/** Resolve the firewall zone covering the router's active WAN uplink (e.g. `wan` or custom ISP zone). */
export async function resolveWanZoneName(client: UbusClient = defaultUbusClient): Promise<string> {
  const [fwRes, wanIface] = await Promise.all([
    client.call<any>('uci', 'get', { config: 'firewall' }).catch(() => ({ values: {} })),
    resolveWanSection(client).catch(() => 'wan')
  ]);
  const values = fwRes?.values ?? fwRes ?? {};
  const candidates = Array.from(new Set([wanIface, 'wan', 'wwan'].filter(Boolean)));
  return pickZoneForNetwork(values, candidates, 'wan');
}

export async function stageWanZone(iface: string, member: boolean, client: UbusClient = defaultUbusClient): Promise<boolean> {
  const r = await client.call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  const wanIface = await resolveWanSection(client).catch(() => 'wan');
  const targetZone = pickZoneForNetwork(values, [wanIface, 'wan', 'wwan'], 'wan');
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] !== 'zone' || (s.name ?? id) !== targetZone) continue;
    const cur = toArr(s.network);
    const next = member ? [...new Set([...cur, iface])] : cur.filter((n) => n !== iface);
    if (next.length !== cur.length) await client.uciSet('firewall', id, { network: next });
    return true;
  }
  return false;
}

// ---- DMZ -------------------------------------------------------------------
export interface DmzState { enabled: boolean; host: string; redirectId: string | null; }

export async function loadDmz(client: UbusClient = defaultUbusClient): Promise<DmzState> {
  const r = await client.call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] === 'redirect' && (s.name === 'DMZ' || s.name === 'dmz' || id === 'dmz')) {
      return { enabled: s.enabled !== '0', host: s.dest_ip ?? '', redirectId: id };
    }
  }
  return { enabled: false, host: '', redirectId: null };
}

export async function setDmz(host: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const [cur, fwRes, wanIface] = await Promise.all([
    loadDmz(client),
    client.call<any>('uci', 'get', { config: 'firewall' }).catch(() => ({ values: {} })),
    resolveWanSection(client).catch(() => 'wan')
  ]);
  const fwValues = fwRes?.values ?? fwRes ?? {};
  const srcZone = pickZoneForNetwork(fwValues, [wanIface, 'wan', 'wwan'], 'wan');
  const destZone = pickZoneForNetwork(fwValues, ['lan'], 'lan');
  if (cur.redirectId) {
    await client.uciSet('firewall', cur.redirectId, { dest_ip: host, enabled: '1' });
  } else {
    await client.uciAdd('firewall', 'redirect', 'dmz', {
      name: 'DMZ', src: srcZone, dest: destZone, proto: 'all', target: 'DNAT', dest_ip: host
    });
  }
  await firewallApply(true, 120, client);
}

export async function clearDmz(client: UbusClient = defaultUbusClient): Promise<void> {
  const cur = await loadDmz(client);
  if (cur.redirectId) {
    await client.uciDelete('firewall', cur.redirectId);
    await firewallApply(false, 120, client);
  }
}

// ---- Port forwarding -------------------------------------------------------
export interface PortFwd {
  id: string;
  name: string;
  proto: string;
  port: string;       // external src_dport
  destPort: string;   // internal dest_port (optional; defaults to port)
  destIp: string;
  srcIp: string;      // optional source restriction
  reflection: boolean;
  enabled: boolean;
}

function protoCanon(v: unknown, fallback = 'tcp'): string {
  const a = toArr(v).map((x) => x.toLowerCase());
  if (!a.length) return fallback;
  if (a.includes('all') || a.includes('any')) return 'all';
  return a.includes('tcp') && a.includes('udp') ? 'tcp udp' : a[0] || fallback;
}
function protoVal(p: string): string | string[] {
  return p === 'tcp udp' ? ['tcp', 'udp'] : p;
}
function isDmzLike(s: any, id: string): boolean {
  return s.name === 'DMZ' || s.name === 'dmz' || id === 'dmz' || (String(s.proto) === 'all' && !s.src_dport);
}

export async function loadPortForwards(client: UbusClient = defaultUbusClient): Promise<PortFwd[]> {
  const r = await client.call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  const out: PortFwd[] = [];
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] !== 'redirect') continue;
    if (String(s.target ?? 'DNAT').toUpperCase() !== 'DNAT') continue;
    if (isDmzLike(s, id) || !s.src_dport) continue;
    out.push({
      id,
      name: s.name ?? '',
      proto: protoCanon(s.proto),
      port: String(s.src_dport ?? ''),
      destPort: String(s.dest_port ?? s.src_dport ?? ''),
      destIp: s.dest_ip ?? '',
      srcIp: String(s.src_ip ?? ''),
      reflection: s.reflection !== '0',
      enabled: s.enabled !== '0'
    });
  }
  return out;
}

export async function addPortForward(
  p: Omit<PortFwd, 'id' | 'enabled'>,
  client: UbusClient = defaultUbusClient,
  rollback = false
): Promise<void> {
  const [fwRes, wanIface] = await Promise.all([
    client.call<any>('uci', 'get', { config: 'firewall' }).catch(() => ({ values: {} })),
    resolveWanSection(client).catch(() => 'wan')
  ]);
  const fwValues = fwRes?.values ?? fwRes ?? {};
  const srcZone = pickZoneForNetwork(fwValues, [wanIface, 'wan', 'wwan'], 'wan');
  const destZone = pickZoneForNetwork(fwValues, ['lan'], 'lan');
  const vals: Record<string, unknown> = {
    name: p.name,
    src: srcZone,
    dest: destZone,
    target: 'DNAT',
    proto: protoVal(p.proto),
    src_dport: p.port,
    dest_ip: p.destIp,
    dest_port: p.destPort || p.port,
    reflection: p.reflection ? '1' : '0'
  };
  if (p.srcIp.trim()) vals.src_ip = p.srcIp.trim();
  await client.uciAdd('firewall', 'redirect', undefined, vals);
  await firewallApply(rollback, rollback ? 90 : 120, client);
}

export async function savePortForward(
  p: PortFwd,
  client: UbusClient = defaultUbusClient,
  rollback = false
): Promise<void> {
  const vals: Record<string, unknown> = {
    name: p.name,
    proto: protoVal(p.proto),
    src_dport: p.port,
    dest_ip: p.destIp,
    dest_port: p.destPort || p.port,
    reflection: p.reflection ? '1' : '0',
    enabled: p.enabled ? '1' : '0'
  };
  if (p.srcIp.trim()) vals.src_ip = p.srcIp.trim();
  await client.uciSet('firewall', p.id, vals);
  if (!p.srcIp.trim()) await client.uciDelete('firewall', p.id, 'src_ip').catch(() => {});
  await firewallApply(rollback, rollback ? 90 : 120, client);
}

export async function deletePortForward(
  id: string,
  client: UbusClient = defaultUbusClient,
  rollback = false
): Promise<void> {
  await client.uciDelete('firewall', id);
  await firewallApply(rollback, rollback ? 90 : 120, client);
}

// ---- Traffic rules ---------------------------------------------------------
export interface FwRule {
  id: string; name: string; src: string; dest: string;
  proto: string; destPort: string; target: Policy; enabled: boolean;
  srcMac: string; srcIp: string; srcPort: string;
}

function ownedElsewhere(name: string): boolean {
  return name.startsWith('Block:') || name.startsWith('Parental');
}

export async function loadRules(client: UbusClient = defaultUbusClient): Promise<FwRule[]> {
  const r = await client.call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  const out: FwRule[] = [];
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] !== 'rule') continue;
    const name = String(s.name ?? '');
    if (ownedElsewhere(name)) continue;
    out.push(sectionToRule(id, s));
  }
  return out;
}

/** One mapping from a UCI rule section to the form model, shared by load and save. */
function sectionToRule(id: string, s: Record<string, unknown>): FwRule {
  return {
    id, name: String(s.name ?? ''),
    src: String(s.src ?? ''), dest: String(s.dest ?? ''),
    proto: protoCanon(s.proto, 'all'), destPort: String(s.dest_port ?? ''),
    target: (s.target ?? 'ACCEPT') as Policy,
    enabled: s.enabled !== '0',
    srcMac: String(s.src_mac ?? ''), srcIp: String(s.src_ip ?? ''), srcPort: String(s.src_port ?? '')
  };
}

// Fields the form shows in a simplified form (protocol lists, multi-value MAC/IP): written back only
// when the user changed them, otherwise the stored value stays exactly as it was (C-62).
const MATCH_FIELDS: [keyof FwRule, string][] = [
  ['proto', 'proto'], ['destPort', 'dest_port'], ['srcMac', 'src_mac'], ['srcIp', 'src_ip'], ['srcPort', 'src_port']
];

function ruleValues(r: Omit<FwRule, 'id'>): Record<string, unknown> {
  const v: Record<string, unknown> = {
    name: r.name, src: r.src, dest: r.dest, target: r.target,
    enabled: r.enabled ? '1' : '0'
  };
  if (r.proto && r.proto !== 'all' && r.proto !== 'any') v.proto = protoVal(r.proto);
  if (r.destPort) v.dest_port = r.destPort;
  if (r.srcMac) v.src_mac = r.srcMac.toUpperCase();
  if (r.srcIp) v.src_ip = r.srcIp;
  if (r.srcPort) v.src_port = r.srcPort;
  return v;
}

function touchesMgmtPort(destPort: string): boolean {
  if (!destPort.trim()) return true;
  for (const tok of destPort.trim().split(/[\s,;]+/).filter(Boolean)) {
    const m = tok.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    const lo = Number(m[1]);
    const hi = m[2] ? Number(m[2]) : lo;
    if ((80 >= lo && 80 <= hi) || (443 >= lo && 443 <= hi) || (22 >= lo && 22 <= hi)) return true;
  }
  return false;
}

/** Detect DROP/REJECT rules that could sever router management or block an entire zone. */
export function assessFirewallRuleRisk(r: Omit<FwRule, 'id'>): string[] {
  if (!r.enabled || (r.target !== 'DROP' && r.target !== 'REJECT')) return [];
  const warnings: string[] = [];
  const hasClientFilter = Boolean(r.srcMac.trim() || r.srcIp.trim());
  const broadSrc = !r.src || r.src === 'lan' || r.src === '*' || r.src === 'any';

  if (!r.dest && broadSrc && !hasClientFilter && touchesMgmtPort(r.destPort)) {
    warnings.push(
      `This ${r.target} rule targets traffic to the router itself (${r.src || 'any zone'} → router) and can block access to Flux or SSH.`
    );
  } else if (broadSrc && !hasClientFilter && !r.destPort.trim()) {
    warnings.push(
      `Blocking all ${r.src || 'any'} → ${r.dest || 'router'} traffic without a device IP/MAC or port filter will cut off clients on that network.`
    );
  }
  return warnings;
}

export async function addRule(r: Omit<FwRule, 'id'>, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciAdd('firewall', 'rule', undefined, ruleValues(r));
  await firewallApply(true, 120, client);
}

export async function saveRule(r: FwRule, client: UbusClient = defaultUbusClient): Promise<void> {
  const cur = await client.call<{ values?: Record<string, unknown> }>('uci', 'get', { config: 'firewall', section: r.id });
  const stored = sectionToRule(r.id, cur?.values ?? {});
  const values = ruleValues(r);
  const cleared: string[] = [];
  for (const [field, option] of MATCH_FIELDS) {
    if (r[field] === stored[field]) delete values[option]; // unchanged: keep the stored value as is
    else if (!(option in values)) cleared.push(option); // changed to empty/"all": remove it
  }
  await client.uciSet('firewall', r.id, values);
  // Absent options are no-ops (ignoreMissing); any other failure stops the save.
  for (const option of cleared) await client.uciDelete('firewall', r.id, option);
  await firewallApply(true, 120, client);
}

export async function deleteRule(id: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciDelete('firewall', id);
  await firewallApply(true, 120, client);
}

/**
 * Full firewall section order with the given rule ids rearranged inside the slots the visible rules
 * already occupy. Rules owned by Block/Parental and every non-rule section keep their position (C-64:
 * `uci order` positions each listed section by index, so a subset would move them ahead of everything).
 */
export function fullSectionOrder(values: Record<string, Record<string, unknown> | undefined>, ids: string[]): string[] {
  const all = Object.entries(values)
    .map(([id, s], i) => ({ id, idx: typeof s?.['.index'] === 'number' ? (s['.index'] as number) : i }))
    .sort((a, b) => a.idx - b.idx)
    .map((e) => e.id);
  const wanted = new Set(ids);
  const queue = ids.filter((id) => id in values);
  return all.map((id) => (wanted.has(id) && queue.length ? queue.shift()! : id));
}

export async function reorderRules(ids: string[], client: UbusClient = defaultUbusClient): Promise<void> {
  const r = await client.call<{ values?: Record<string, Record<string, unknown>> }>('uci', 'get', { config: 'firewall' });
  await client.uciOrder('firewall', fullSectionOrder(r?.values ?? {}, ids));
  await firewallApply(true, 120, client);
}
