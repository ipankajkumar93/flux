// Health probes before `uci confirm` (U-TD1, TO_DO item 1). After an apply with rollback, the change is
// confirmed only once the services it touched are running again; if one does not come back within its
// budget, Flux does not confirm and the router's own rollback restores the old settings.
//
// Regression-based on purpose: whatever was running just BEFORE the apply must run again (Wi-Fi radios
// and their networks, interfaces, dnsmasq). Something that was already down (WAN cable out) can't make a
// change fail. Something the change switched off on purpose (radio/SSID disabled, interface auto=0 or
// removed) is skipped, read from the new config. Known limit: a brand-new SSID that never starts is not
// caught (it had nothing running before).
//
// Reads (all already in the flux + flux-readonly ACLs): `luci-rpc getWirelessDevices` / `network.wireless
// status` via net.ts `wirelessStatus` (shape UNVERIFIED without radios), `network.interface dump`,
// `service list {name:"dnsmasq"}` (both VERIFIED on 25.12.6), `uci get` wireless/network.
import { tr } from './i18n';
import { POLL_MS, TIMEOUT_MS } from './defaults';
import { defaultUbusClient, registerApplyHooks, type UbusClient } from './ubus';
import { callChecked, getUciConfig, InterfaceDump, ServiceList, type UciSection } from './schemas';
import { wirelessStatus } from './net';
import { MOCK_ENABLED } from './mockUbus';
import { createUplinkReviver } from './uplinkRevive';

// The demo build has no services to restart, so it waits only briefly (like confirm.ts VERIFY_TIMING).
const HEALTH_TIMING = MOCK_ENABLED
  ? { budgetMs: 3_000, dfsBudgetMs: 3_000, intervalMs: 300 }
  : { budgetMs: TIMEOUT_MS.healthProbe, dfsBudgetMs: TIMEOUT_MS.healthProbeDfs, intervalMs: POLL_MS.healthProbe };

/** Test/demo hook: shrink the probe budget and interval (never used by production screens). */
export function setHealthTiming(t: Partial<typeof HEALTH_TIMING>): void {
  Object.assign(HEALTH_TIMING, t);
}

export type ProbeService = 'wireless' | 'network' | 'dhcp';
const SERVICES: readonly ProbeService[] = ['wireless', 'network', 'dhcp'];

export interface RadioSnap {
  up: boolean;
  /** iface section → its SSID, for the interfaces that had a running ifname. */
  running: Record<string, string>;
}
export interface ServiceSnapshot {
  wireless?: Record<string, RadioSnap>;
  /** Names of interfaces that were up (loopback left out). */
  network?: string[];
  /** Running dnsmasq instances. */
  dhcp?: number;
}
/** What the new config switched off or removed on purpose (from `uci get` after the apply). */
export interface ProbeIntent {
  radiosOff: string[];
  ifacesOff: string[];
  netOff: string[];
  /** wifi-iface sections still in the new config; null when it could not be read (then nothing is "removed"). */
  ifacesInConfig: string[] | null;
  /** interface sections still in the new config; null when it could not be read. */
  netInConfig: string[] | null;
}
export interface ProbeResult {
  service: ProbeService;
  state: 'ok' | 'fail' | 'unknown';
  /** Radios / networks / interfaces that did not come back. */
  missing: string[];
}

/** Probed services among the configs an apply covers. */
export function probeScope(configs: readonly string[]): ProbeService[] {
  return SERVICES.filter((s) => configs.includes(s));
}

const isOff = (s: UciSection | undefined, opt: string, offValue: string) => String(s?.[opt] ?? '') === offValue;

/** Networks an enabled SSID (on an enabled radio) still attaches to in the new wireless config. */
function networksOfEnabledSsids(wireless: Record<string, UciSection>): Set<string> {
  const nets = new Set<string>();
  for (const s of Object.values(wireless)) {
    if (s['.type'] !== 'wifi-iface' || isOff(s, 'disabled', '1')) continue;
    const radio = typeof s.device === 'string' ? wireless[s.device] : undefined;
    if (isOff(radio, 'disabled', '1')) continue;
    const raw = s.network;
    for (const n of (Array.isArray(raw) ? raw : String(raw ?? '').split(/\s+/)).map(String)) if (n) nets.add(n);
  }
  return nets;
}

// Protocols that ride on a device they do not create themselves: without `device` (or legacy `ifname`)
// such an interface comes up only through an SSID that names it (e.g. a Wi-Fi uplink `wwan`).
const LINKED_PROTOS = new Set(['static', 'dhcp', 'dhcpv6']);

/**
 * An interface the change left without any link: no device of its own and no enabled SSID attached any
 * more (HIL HW-4: switching to Wired AP deletes the Wi-Fi uplink SSID, so `wwan` can no longer come up).
 * Unknown when the wireless config could not be read (wifiNets null): then it is not skipped.
 */
function leftWithoutLink(name: string, s: UciSection, wifiNets: Set<string> | null): boolean {
  if (!wifiNets || !LINKED_PROTOS.has(String(s.proto ?? ''))) return false;
  if (String(s.device ?? s.ifname ?? '').trim()) return false;
  return !wifiNets.has(name);
}

/**
 * Intent from the new config: radios/ifaces with disabled=1, interfaces with auto=0/disabled=1 or left
 * without any link, and what is left.
 */
export function intentFrom(
  wireless: Record<string, UciSection> | null,
  network: Record<string, UciSection> | null
): ProbeIntent {
  const names = (cfg: Record<string, UciSection> | null, type: string, off?: (s: UciSection, name: string) => boolean) =>
    Object.entries(cfg ?? {})
      .filter(([n, s]) => s['.type'] === type && (!off || off(s, n)))
      .map(([n]) => n);
  const wifiNets = wireless ? networksOfEnabledSsids(wireless) : null;
  return {
    radiosOff: names(wireless, 'wifi-device', (s) => isOff(s, 'disabled', '1')),
    ifacesOff: names(wireless, 'wifi-iface', (s) => isOff(s, 'disabled', '1')),
    netOff: names(
      network,
      'interface',
      (s, n) => isOff(s, 'auto', '0') || isOff(s, 'disabled', '1') || leftWithoutLink(n, s, wifiNets)
    ),
    ifacesInConfig: wireless ? names(wireless, 'wifi-iface') : null,
    netInConfig: network ? names(network, 'interface') : null
  };
}

/** Pure: compare what ran before the apply with what runs now. */
export function evaluateHealth(
  scope: readonly ProbeService[],
  before: ServiceSnapshot,
  after: ServiceSnapshot,
  intent: ProbeIntent
): ProbeResult[] {
  const removed = (inConfig: string[] | null, name: string) => inConfig !== null && !inConfig.includes(name);
  return scope.map((service): ProbeResult => {
    const b = before[service];
    const a = after[service];
    if (b === undefined || a === undefined) return { service, state: 'unknown', missing: [] };
    const missing: string[] = [];
    if (service === 'wireless') {
      const bw = b as Record<string, RadioSnap>;
      const aw = a as Record<string, RadioSnap>;
      for (const [radio, snap] of Object.entries(bw)) {
        if (!snap.up || intent.radiosOff.includes(radio)) continue;
        const now = aw[radio];
        for (const [section, ssid] of Object.entries(snap.running)) {
          if (intent.ifacesOff.includes(section) || removed(intent.ifacesInConfig, section)) continue;
          if (!now?.up || !(section in now.running)) missing.push(ssid || section);
        }
        if (!Object.keys(snap.running).length && !now?.up) missing.push(radio);
      }
    } else if (service === 'network') {
      for (const iface of b as string[]) {
        if (intent.netOff.includes(iface) || removed(intent.netInConfig, iface)) continue;
        if (!(a as string[]).includes(iface)) missing.push(iface);
      }
    } else if ((a as number) < (b as number)) {
      missing.push('dnsmasq');
    }
    return { service, state: missing.length ? 'fail' : 'ok', missing };
  });
}

/** Probe budget from the apply (user Q1): 45 s, 75 s when an enabled 5 GHz radio may run a DFS check. */
export function probeBudgetMs(scope: readonly ProbeService[], wireless: Record<string, UciSection>): number {
  if (!scope.includes('wireless')) return HEALTH_TIMING.budgetMs;
  const dfs = Object.values(wireless).some((s) => {
    if (s['.type'] !== 'wifi-device' || isOff(s, 'disabled', '1')) return false;
    const band = String(s.band ?? '');
    const ch = String(s.channel ?? 'auto');
    if (band && band !== '5g') return false;
    if (ch === 'auto' || ch === '0') return band === '5g';
    const n = Number(ch);
    return n >= 52 && n <= 144;
  });
  return dfs ? HEALTH_TIMING.dfsBudgetMs : HEALTH_TIMING.budgetMs;
}

// ---- router reads ----------------------------------------------------------------------------------
const opts = { timeoutMs: TIMEOUT_MS.healthRead, retries: 0 };

async function readWireless(client: UbusClient): Promise<Record<string, RadioSnap>> {
  const radios = await wirelessStatus(client);
  const out: Record<string, RadioSnap> = {};
  for (const [name, r] of Object.entries(radios)) {
    const running: Record<string, string> = {};
    for (const i of r.interfaces ?? []) if (i.section && i.ifname) running[i.section] = i.config?.ssid ?? '';
    out[name] = { up: r.up === true, running };
  }
  return out;
}
async function readNetwork(client: UbusClient): Promise<string[]> {
  const d = await callChecked(InterfaceDump, 'network.interface', 'dump', {}, opts, client);
  return (d.interface ?? [])
    .filter((i) => i.up === true && i.interface && i.interface !== 'loopback')
    .map((i) => i.interface!);
}
async function readDhcp(client: UbusClient): Promise<number> {
  const r = await callChecked(ServiceList, 'service', 'list', { name: 'dnsmasq' }, opts, client);
  const inst = r.dnsmasq?.instances ?? {};
  return Object.values(inst).filter((i) => (i as { running?: unknown })?.running === true).length;
}

/** What runs now, for the services in scope; a failed read leaves that service out (unknown). */
export async function snapshotServices(
  scope: readonly ProbeService[],
  client: UbusClient = defaultUbusClient
): Promise<ServiceSnapshot> {
  const [w, n, d] = await Promise.all([
    scope.includes('wireless') ? readWireless(client).catch(() => undefined) : undefined,
    scope.includes('network') ? readNetwork(client).catch(() => undefined) : undefined,
    scope.includes('dhcp') ? readDhcp(client).catch(() => undefined) : undefined
  ]);
  const snap: ServiceSnapshot = {};
  if (w) snap.wireless = w;
  if (n) snap.network = n;
  if (d !== undefined) snap.dhcp = d;
  return snap;
}

// ---- before-apply snapshot, per client --------------------------------------------------------------
interface Before {
  scope: ProbeService[];
  snap: ServiceSnapshot;
  at: number;
}
const befores = new WeakMap<UbusClient, Before>();

/** Snapshot taken by the pre-apply hook for this client's last apply, once. */
export function takeBefore(client: UbusClient): Before | undefined {
  const b = befores.get(client);
  befores.delete(client);
  return b;
}

let installed = false;
/** Register the pre-apply snapshot with ubus.ts (called once by confirm.ts). Never blocks an apply. */
export function installHealthHook(): void {
  if (installed) return;
  installed = true;
  registerApplyHooks('health', {
    before: async (client, configs, rollback) => {
      befores.delete(client);
      const scope = rollback ? probeScope(configs) : [];
      if (!scope.length) return;
      const snap = await snapshotServices(scope, client).catch(() => ({}));
      befores.set(client, { scope, snap, at: Date.now() });
    }
  });
}

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * Wait until everything that ran before the apply runs again, or the budget (from the apply, capped at
 * `deadlineAt`) runs out. Returns the last results; never throws.
 */
export async function waitForHealth(
  client: UbusClient,
  before: Before,
  opts: { deadlineAt: number; intervalMs?: number; isCancelled?: () => boolean }
): Promise<ProbeResult[]> {
  const [wcfg, ncfg] = await Promise.all([
    before.scope.includes('wireless') ? getUciConfig('wireless', client).catch(() => null) : null,
    before.scope.includes('network') ? getUciConfig('network', client).catch(() => null) : null
  ]);
  const intent = intentFrom(wcfg, ncfg);
  const until = Math.min(before.at + probeBudgetMs(before.scope, wcfg ?? {}), opts.deadlineAt);
  let results: ProbeResult[] = before.scope.map((service) => ({ service, state: 'unknown', missing: [] }));
  // HW-22: a Wi-Fi uplink that netifd left without its device is brought back once, then re-checked.
  const reviver = before.scope.includes('network') ? createUplinkReviver(client) : null;
  for (;;) {
    if (opts.isCancelled?.()) return results;
    const now = await snapshotServices(before.scope, client);
    results = evaluateHealth(before.scope, before.snap, now, intent);
    if (!results.some((r) => r.state === 'fail') || Date.now() >= until) return results;
    const lost = results.find((r) => r.service === 'network' && r.state === 'fail')?.missing;
    if (reviver && lost?.length) await reviver.tick(lost);
    await sleep(Math.min(opts.intervalMs ?? HEALTH_TIMING.intervalMs, until - Date.now()));
  }
}

const SERVICE_NAME: Record<ProbeService, () => string> = {
  wireless: () => tr('health.wifi', 'Wi-Fi'),
  network: () => tr('health.network', 'Network'),
  dhcp: () => tr('health.dhcp', 'DHCP and DNS')
};

/** "Wi-Fi network “Home” did not start" style text for the failed results, or '' when none failed. */
export function healthFailureText(results: readonly ProbeResult[]): string {
  const failed = results.filter((r) => r.state === 'fail');
  if (!failed.length) return '';
  return failed
    .map((r) =>
      tr('health.didNotStart', '{service} did not come back: {what}', {
        service: SERVICE_NAME[r.service](),
        what: r.missing.join(', ')
      })
    )
    .join('; ');
}

/** Services that could not be checked (read failed), for a warning; '' when all were checked. */
export function healthUnknownText(results: readonly ProbeResult[]): string {
  const unknown = results.filter((r) => r.state === 'unknown').map((r) => SERVICE_NAME[r.service]());
  return unknown.length
    ? tr('health.unchecked', 'Could not check {list} after the change.', { list: unknown.join(', ') })
    : '';
}

/** Names of the services being checked, for the confirm dialog ("Checking Wi-Fi, DHCP and DNS…"). */
export function checkingLabel(scope: readonly ProbeService[]): string {
  return tr('health.checking', 'Checking {list}…', { list: scope.map((s) => SERVICE_NAME[s]()).join(', ') });
}
