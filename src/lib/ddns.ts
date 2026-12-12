// Dynamic DNS (ddns-scripts). Keeps a hostname pointed at your changing public
// IP. Each entry is a `config service` in /etc/config/ddns. If ddns-scripts
// isn't installed the config read fails and we report it as unavailable.
import { call, uciGet, uciAdd, uciSet, uciDelete } from './ubus';
import { applyWithVerifiedConfirm } from './confirm';

export interface DdnsService {
  id: string;
  name: string;      // section name (e.g. myddns_ipv4)
  provider: string;  // service_name
  hostname: string;  // lookup_host / domain
  username: string;
  enabled: boolean;
}

export interface DdnsProvider {
  value: string;
  label: string;
}

export interface DdnsState {
  installed: boolean;
  services: DdnsService[];
  providers: DdnsProvider[];
}

// Fallback provider list when /usr/share/ddns/list is unavailable or blocked by pre-upgrade ACL.
export const DDNS_PROVIDERS: DdnsProvider[] = [
  { value: 'duckdns.org', label: 'DuckDNS (duckdns.org)' },
  { value: 'dynv6.com', label: 'dynv6 (dynv6.com)' },
  { value: 'dyn.com', label: 'Dyn (dyn.com)' },
  { value: 'dynu.com', label: 'Dynu (dynu.com)' },
  { value: 'afraid.org-basicauth', label: 'FreeDNS (afraid.org)' },
  { value: 'no-ip.com', label: 'No-IP (no-ip.com)' },
  { value: 'cloudflare.com-v4', label: 'Cloudflare (cloudflare.com-v4)' }
];

const KNOWN_LABELS = new Map<string, string>(DDNS_PROVIDERS.map((p) => [p.value, p.label]));

export function parseDdnsServiceList(raw: string): DdnsProvider[] {
  const seen = new Set<string>();
  const list: DdnsProvider[] = [];
  for (const line of String(raw || '').split('\n')) {
    const val = line.trim().replace(/^"|"$/g, '');
    if (!val || val.startsWith('#') || seen.has(val)) continue;
    seen.add(val);
    list.push({ value: val, label: KNOWN_LABELS.get(val) ?? val });
  }
  return list.sort((a, b) => a.label.localeCompare(b.label));
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

async function loadDdnsProviders(): Promise<DdnsProvider[]> {
  try {
    const r = await call<{ data?: string }>('file', 'read', { path: '/usr/share/ddns/list' }, { retries: 0 });
    const parsed = parseDdnsServiceList(r?.data ?? '');
    if (parsed.length) return parsed;
  } catch { /* fall back to built-in common providers */ }
  return DDNS_PROVIDERS;
}

export async function loadDdns(): Promise<DdnsState> {
  let values: Record<string, any>;
  try {
    const r = await uciGet('ddns');
    values = ((r as any)?.values ?? r ?? {}) as Record<string, any>;
  } catch {
    return { installed: false, services: [], providers: DDNS_PROVIDERS };
  }
  const services: DdnsService[] = [];
  for (const [id, s] of Object.entries<any>(values)) {
    if (s?.['.type'] !== 'service') continue;
    services.push({
      id,
      name: text(s['.name']) || id,
      provider: text(s.service_name),
      hostname: text(s.lookup_host) || text(s.domain),
      username: text(s.username),
      enabled: text(s.enabled) === '1'
    });
  }
  const providers = await loadDdnsProviders();
  return { installed: true, services, providers };
}

async function reload(): Promise<void> {
  await call('file', 'exec', { command: '/etc/init.d/ddns', params: ['reload'] }).catch(() => {});
}

export async function setDdnsEnabled(id: string, on: boolean): Promise<void> {
  await uciSet('ddns', id, { enabled: on ? '1' : '0' });
  await applyWithVerifiedConfirm({ configs: ['ddns'] });
  await reload();
}

export interface NewDdns {
  name: string;
  provider: string;
  hostname: string;
  username: string;
  password: string;
}

export async function addDdns(d: NewDdns): Promise<void> {
  const name = (d.name || d.hostname).trim().replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'ddns';
  const values: Record<string, unknown> = {
    enabled: '1',
    service_name: d.provider,
    lookup_host: d.hostname,
    domain: d.hostname,
    username: d.username,
    password: d.password,
    interface: 'wan',
    ip_source: 'network',
    ip_network: 'wan',
    use_https: '1',
    check_interval: '10',
    check_unit: 'minutes'
  };
  await uciAdd('ddns', 'service', name, values);
  await applyWithVerifiedConfirm({ configs: ['ddns'] });
  await reload();
}

export async function deleteDdns(id: string): Promise<void> {
  await uciDelete('ddns', id);
  await applyWithVerifiedConfirm({ configs: ['ddns'] });
  await reload();
}
