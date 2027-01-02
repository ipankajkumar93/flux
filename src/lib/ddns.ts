// Dynamic DNS (ddns-scripts). Keeps a hostname pointed at your changing public
// IP. Each entry is a `config service` in /etc/config/ddns. If ddns-scripts
// isn't installed the config read fails and we report it as unavailable.
import { tr } from './i18n';
import { uciAdd, uciSet, uciDelete, UbusError } from './ubus';
import { DdnsStatusReply, FileList, callChecked, getUciConfig, type UciSection } from './schemas';
import { statExists } from './capabilities';
import { execOk } from './exec';
import { applyWithVerifiedConfirm } from './confirm';
import { resolveWanSection } from './wan';
import { isHostnameOrIp, isIpv4, isIpv6, isSafeUciText } from './validate';

const UBUS_NOT_FOUND = 4;
const SECTION_ID_RE = /^[A-Za-z0-9_]+$/;
const PROVIDER_RE = /^[A-Za-z0-9._-]+$/;

export type DdnsRuntimeState = 'ok' | 'auth_error' | 'network_error' | 'error' | 'paused' | 'unknown';

export interface DdnsService {
  id: string;
  name: string;      // section name (e.g. myddns_ipv4)
  provider: string;  // service_name
  hostname: string;  // lookup_host / domain
  username: string;
  enabled: boolean;
  state: DdnsRuntimeState;
  lastIp: string;
  lastUpdate: string;
  statusError: string;
}

const VALID_STATES = new Set<DdnsRuntimeState>(['ok', 'auth_error', 'network_error', 'error', 'paused', 'unknown']);
function normalizeState(raw: string | undefined, enabled: boolean): DdnsRuntimeState {
  if (!enabled) return 'paused';
  return raw && VALID_STATES.has(raw as DdnsRuntimeState) ? (raw as DdnsRuntimeState) : 'unknown';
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

/** Labels for well-known providers; any other provider file is shown by its own name. */
const KNOWN_LABELS = new Map<string, string>([
  ['duckdns.org', 'DuckDNS (duckdns.org)'],
  ['dynv6.com', 'dynv6 (dynv6.com)'],
  ['dyn.com', 'Dyn (dyn.com)'],
  ['dynu.com', 'Dynu (dynu.com)'],
  ['afraid.org-basicauth', 'FreeDNS (afraid.org)'],
  ['no-ip.com', 'No-IP (no-ip.com)'],
  ['cloudflare.com-v4', 'Cloudflare (cloudflare.com-v4)']
]);

/**
 * Fallback when the router's provider files cannot be listed: only providers that base ddns-scripts
 * ships (VERIFIED 2.8.7 on 25.12.7; No-IP and Cloudflare need extra packages, HW-38).
 */
export const DDNS_PROVIDERS: DdnsProvider[] = ['duckdns.org', 'dynv6.com', 'dyn.com', 'dynu.com', 'afraid.org-basicauth'].map(
  (value) => ({ value, label: KNOWN_LABELS.get(value) ?? value })
);

/**
 * HW-38 (VERIFIED ddns-scripts 2.8.7): each provider is /usr/share/ddns/{default,custom}/<name>.json
 * (the old /usr/share/ddns/list is no longer shipped). Builds the sorted, de-duplicated list.
 */
export function providersFromFiles(names: string[]): DdnsProvider[] {
  const seen = new Set<string>();
  const out: DdnsProvider[] = [];
  for (const n of names) {
    const value = n.endsWith('.json') ? n.slice(0, -5) : '';
    if (!value || !PROVIDER_RE.test(value) || seen.has(value)) continue;
    seen.add(value);
    out.push({ value, label: KNOWN_LABELS.get(value) ?? value });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

export const DDNS_PROVIDER_DIRS = ['/usr/share/ddns/default', '/usr/share/ddns/custom'];
/** HW-39: shipped by ddns-scripts and removed with it (VERIFIED `apk info -L`); apk keeps a changed /etc/config/ddns. */
export const DDNS_UPDATER = '/usr/lib/ddns/dynamic_dns_updater.sh';

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

/** Providers on the router, or null when no provider directory could be listed. */
async function routerProviders(): Promise<DdnsProvider[] | null> {
  const names: string[] = [];
  let listed = false;
  for (const path of DDNS_PROVIDER_DIRS) {
    try {
      const r = await callChecked(FileList, 'file', 'list', { path }, { retries: 0 });
      listed = true;
      for (const e of r.entries) if (e.type === 'file' && e.name) names.push(e.name);
    } catch { /* custom/ is optional; a refused list falls back below */ }
  }
  return listed ? providersFromFiles(names) : null;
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
  // HW-39: a config left behind after removing ddns-scripts is not an installed DDNS client.
  if (!(await statExists([DDNS_UPDATER]))) return { installed: false, services: [], providers: DDNS_PROVIDERS };
  const [statusReply, fromRouter] = await Promise.all([
    callChecked(DdnsStatusReply, 'flux.ddns', 'status', {}, { retries: 0 }).catch(() => null),
    routerProviders()
  ]);
  const statuses = statusReply?.services ?? {};
  const services: DdnsService[] = [];
  for (const [id, s] of Object.entries(values)) {
    if (s?.['.type'] !== 'service') continue;
    const enabled = text(s.enabled) === '1';
    const st = statuses[id];
    services.push({
      id,
      name: text(s['.name']) || id,
      provider: text(s.service_name),
      hostname: text(s.lookup_host) || text(s.domain),
      username: text(s.username),
      enabled,
      state: normalizeState(st?.state, enabled),
      lastIp: text(st?.lastIp),
      lastUpdate: text(st?.lastUpdate),
      statusError: text(st?.error)
    });
  }
  return { installed: true, services, providers: fromRouter?.length ? fromRouter : DDNS_PROVIDERS };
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
  // HW-38: never save a provider the router has no definition for (it could never update).
  const known = await routerProviders();
  if (known && !known.some((p) => p.value === d.provider)) {
    throw new Error(tr('ddns.providerNotOnRouter', 'The router has no definition for {p}. Install its ddns-scripts provider package first.', { p: d.provider }));
  }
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
