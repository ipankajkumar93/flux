// Firewall zones, defaults (flow offloading), port forwarding, traffic rules & DMZ (fw4/nftables).
import { call, uciSet, uciAdd, uciDelete, uciOrder, firewallApply } from './ubus';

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

export async function loadFirewall(): Promise<{ defaults: FwDefaults | null; zones: FwZone[]; forwards: FwForward[] }> {
  const r = await call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  let defaults: FwDefaults | null = null;
  const zones: FwZone[] = [];
  const forwards: FwForward[] = [];
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] === 'defaults') {
      defaults = {
        id,
        synFlood: truthy(s.syn_flood ?? s.synflood_protect ?? '1'),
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

export async function saveDefaults(d: FwDefaults): Promise<void> {
  await uciSet('firewall', d.id, {
    synflood_protect: d.synFlood ? '1' : '0',
    drop_invalid: d.dropInvalid ? '1' : '0',
    flow_offloading: d.flowOffload ? '1' : '0',
    flow_offloading_hw: d.flowOffload && d.hwOffload ? '1' : '0'
  });
  await firewallApply();
}

export async function saveZone(z: FwZone): Promise<void> {
  await uciSet('firewall', z.id, {
    input: z.input,
    output: z.output,
    forward: z.forward,
    masq: z.masq ? '1' : '0'
  });
  await firewallApply(true);
}

export async function addForwarding(src: string, dest: string): Promise<void> {
  await uciAdd('firewall', 'forwarding', undefined, { src, dest });
  await firewallApply(true);
}

export async function deleteForwarding(id: string): Promise<void> {
  await uciDelete('firewall', id);
  await firewallApply(true);
}

export async function stageWanZone(iface: string, member: boolean): Promise<boolean> {
  const r = await call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] !== 'zone' || s.name !== 'wan') continue;
    const cur = toArr(s.network);
    const next = member ? [...new Set([...cur, iface])] : cur.filter((n) => n !== iface);
    if (next.length !== cur.length) await uciSet('firewall', id, { network: next });
    return true;
  }
  return false;
}

// ---- DMZ -------------------------------------------------------------------
export interface DmzState { enabled: boolean; host: string; redirectId: string | null; }

export async function loadDmz(): Promise<DmzState> {
  const r = await call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] === 'redirect' && (s.name === 'DMZ' || s.name === 'dmz' || id === 'dmz')) {
      return { enabled: s.enabled !== '0', host: s.dest_ip ?? '', redirectId: id };
    }
  }
  return { enabled: false, host: '', redirectId: null };
}

export async function setDmz(host: string): Promise<void> {
  const cur = await loadDmz();
  if (cur.redirectId) {
    await uciSet('firewall', cur.redirectId, { dest_ip: host, enabled: '1' });
  } else {
    await uciAdd('firewall', 'redirect', 'dmz', {
      name: 'DMZ', src: 'wan', dest: 'lan', proto: 'all', target: 'DNAT', dest_ip: host
    });
  }
  await firewallApply(true);
}

export async function clearDmz(): Promise<void> {
  const cur = await loadDmz();
  if (cur.redirectId) {
    await uciDelete('firewall', cur.redirectId);
    await firewallApply();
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

export async function loadPortForwards(): Promise<PortFwd[]> {
  const r = await call<any>('uci', 'get', { config: 'firewall' });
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

export async function addPortForward(p: Omit<PortFwd, 'id' | 'enabled'>): Promise<void> {
  const vals: Record<string, unknown> = {
    name: p.name,
    src: 'wan',
    dest: 'lan',
    target: 'DNAT',
    proto: protoVal(p.proto),
    src_dport: p.port,
    dest_ip: p.destIp,
    dest_port: p.destPort || p.port,
    reflection: p.reflection ? '1' : '0'
  };
  if (p.srcIp.trim()) vals.src_ip = p.srcIp.trim();
  await uciAdd('firewall', 'redirect', undefined, vals);
  await firewallApply();
}

export async function savePortForward(p: PortFwd): Promise<void> {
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
  await uciSet('firewall', p.id, vals);
  if (!p.srcIp.trim()) await uciDelete('firewall', p.id, 'src_ip').catch(() => {});
  await firewallApply();
}

export async function deletePortForward(id: string): Promise<void> {
  await uciDelete('firewall', id);
  await firewallApply();
}

// ---- Traffic rules ---------------------------------------------------------
export interface FwRule {
  id: string; name: string; src: string; dest: string;
  proto: string; destPort: string; target: Policy; enabled: boolean;
  srcMac: string; srcIp: string; srcPort: string;
}

function ownedElsewhere(name: string): boolean {
  return name.startsWith('Block:') || name.startsWith('Parental:');
}

export async function loadRules(): Promise<FwRule[]> {
  const r = await call<any>('uci', 'get', { config: 'firewall' });
  const values = r?.values ?? r ?? {};
  const out: FwRule[] = [];
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] !== 'rule') continue;
    const name = String(s.name ?? '');
    if (ownedElsewhere(name)) continue;
    out.push({
      id, name,
      src: String(s.src ?? ''), dest: String(s.dest ?? ''),
      proto: protoCanon(s.proto, 'all'), destPort: String(s.dest_port ?? ''),
      target: (s.target ?? 'ACCEPT') as Policy,
      enabled: s.enabled !== '0',
      srcMac: String(s.src_mac ?? ''), srcIp: String(s.src_ip ?? ''), srcPort: String(s.src_port ?? '')
    });
  }
  return out;
}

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

export async function addRule(r: Omit<FwRule, 'id'>): Promise<void> {
  await uciAdd('firewall', 'rule', undefined, ruleValues(r));
  await firewallApply();
}

export async function saveRule(r: FwRule): Promise<void> {
  await uciSet('firewall', r.id, ruleValues(r));
  if (!r.proto || r.proto === 'all' || r.proto === 'any') await uciDelete('firewall', r.id, 'proto').catch(() => {});
  if (!r.destPort) await uciDelete('firewall', r.id, 'dest_port').catch(() => {});
  if (!r.srcMac) await uciDelete('firewall', r.id, 'src_mac').catch(() => {});
  if (!r.srcIp) await uciDelete('firewall', r.id, 'src_ip').catch(() => {});
  if (!r.srcPort) await uciDelete('firewall', r.id, 'src_port').catch(() => {});
  await firewallApply();
}

export async function deleteRule(id: string): Promise<void> {
  await uciDelete('firewall', id);
  await firewallApply();
}

export async function reorderRules(ids: string[]): Promise<void> {
  await uciOrder('firewall', ids);
  await firewallApply();
}
