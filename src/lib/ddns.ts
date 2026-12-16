// Dynamic DNS (ddns-scripts). Keeps a hostname pointed at your changing public
// IP. Each entry is a `config service` in /etc/config/ddns. If ddns-scripts
// isn't installed the config read fails and we report it as unavailable.
import { tr } from './i18n';
import { call, uciAdd, uciSet, uciDelete, UbusError } from './ubus';
import { getUciConfig, type UciSection } from './schemas';
import { execOk } from './exec';
import { applyWithVerifiedConfirm } from './confirm';
import { resolveWanSection } from './wan';
import { isHostnameOrIp, isIpv4, isIpv6, isSafeUciText } from './validate';

const UBUS_NOT_FOUND = 4;
const SECTION_ID_RE = /^[A-Za-z0-9_]+$/;
const PROVIDER_RE = /^[A-Za-z0-9._-]+$/;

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
  let values: Record<string, UciSection>;
  try {
    values = await getUciConfig('ddns');
  } catch (e) {
    // Only "no ddns config" means ddns-scripts is missing; any other failure must surface as an error (C-17).
    if (e instanceof UbusError && e.code === UBUS_NOT_FOUND) return { installed: false, services: [], providers: DDNS_PROVIDERS };
    throw e;
  }
  const services: DdnsService[] = [];
  for (const [id, s] of Object.entries(values)) {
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

/** Reloads ddns after the config is saved; a failure is returned as a warning, not swallowed (C-20). */
async function reload(): Promise<string[]> {
  const warnings: string[] = [];
  await execOk('/etc/init.d/ddns', ['reload']).catch((e: unknown) => {
    warnings.push(`The DDNS service did not reload (${(e as Error)?.message || 'no answer'}); restart it from Services.`);
  });
  return warnings;
}

export async function setDdnsEnabled(id: string, on: boolean): Promise<string[]> {
  if (!SECTION_ID_RE.test(id)) throw new Error(tr('ddns.invalidDdnsEntry', 'Invalid DDNS entry'));
  await uciSet('ddns', id, { enabled: on ? '1' : '0' });
  await applyWithVerifiedConfirm({ configs: ['ddns'] });
  return reload();
}

/** Problem with a new DDNS entry, '' when valid (checked by addDdns, not only by the screen; C-15). */
export function ddnsProblem(d: NewDdns): string {
  const host = d.hostname.trim();
  if (!host) return 'Enter the hostname to keep updated';
  if (!isHostnameOrIp(host) || isIpv4(host) || isIpv6(host)) return 'Enter a valid hostname, e.g. myhome.duckdns.org';
  if (!PROVIDER_RE.test(d.provider)) return 'Choose a DDNS provider';
  if (!isSafeUciText(d.username) || !isSafeUciText(d.password)) return 'The username or password contains characters that cannot be stored';
  return '';
}

export interface NewDdns {
  name: string;
  provider: string;
  hostname: string;
  username: string;
  password: string;
}

export async function addDdns(d: NewDdns): Promise<string[]> {
  const bad = ddnsProblem(d);
  if (bad) throw new Error(bad);
  // Lowercase and unique, so a second entry never overwrites an existing section (C-16).
  const existing = Object.keys((await getUciConfig('ddns')));
  const base = (d.name || d.hostname).trim().replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'ddns';
  const taken = new Set(existing.map((x) => x.toLowerCase()));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
  const wan = await resolveWanSection();
  const values: Record<string, unknown> = {
    enabled: '1',
    service_name: d.provider,
    lookup_host: d.hostname,
    domain: d.hostname,
    username: d.username,
    password: d.password,
    interface: wan,
    ip_source: 'network',
    ip_network: wan,
    use_https: '1',
    check_interval: '10',
    check_unit: 'minutes'
  };
  await uciAdd('ddns', 'service', name, values);
  await applyWithVerifiedConfirm({ configs: ['ddns'] });
  return reload();
}

export async function deleteDdns(id: string): Promise<string[]> {
  if (!SECTION_ID_RE.test(id)) throw new Error(tr('ddns.invalidDdnsEntry', 'Invalid DDNS entry'));
  await uciDelete('ddns', id);
  await applyWithVerifiedConfirm({ configs: ['ddns'] });
  return reload();
}
