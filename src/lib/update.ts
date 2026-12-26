// Self-update: bring the Flux packages (and only those) up to the version
// in the signed package feed, from the browser.
//
// This module only ever runs these apk command lines (OpenWrt 25.12+):
//     apk update
//     apk list --upgradable
//     apk add --upgrade <name>   for <name> = flux | flux-full | flux-mesh
// NOTE: the rpcd ACL is wider than this module. It also grants `apk add [!-]*` /
// `apk del [!-]*` for the Software screen, and rpcd matches exec ACLs with fnmatch,
// where `*` also matches spaces and dashes. The `flux` admin group is therefore
// root-equivalent (as is its crontab write access); see openwrt/README.md.
// The feed itself is signed and the router verifies it, exactly as on the command line.
import { tr } from './i18n';
import { OPENWRT_LAN_IP, TIMEOUT_MS } from './defaults';
import { pollUntil } from './poll';
import { derived, get, writable } from 'svelte/store';
import { defaultUbusClient, getVolatileAuthCreds, type UbusClient } from './ubus';
import { execFile } from './exec';
import { BoardInfo, MeshNodes, callChecked, getUciSection, readFileText, type MeshNode, type UciSection } from './schemas';
import { autoAuthenticateBeacons, getBeaconAuthState, getBeaconClient } from './beaconSession';
import { reloginRequired, rebootingState, session } from './stores';
import { errorText, errorCode } from './errors';

export const AUTO_UPDATE_INTERVAL_MS = 12 * 60 * 60 * 1000;
const UPDATE_CACHE_KEY = 'flux-update-check-v1';
const FLEET_UPDATE_CACHE_KEY = 'flux-fleet-updates-v1';

export type PackageManager = 'apk';
const OURS = ['flux', 'flux-full', 'flux-mesh'];

export interface UpdateItem { name: string; from: string; to: string; }
export interface UpdateCheck {
  pm: PackageManager | null;
  /** Is the Flux feed configured? null = could not tell. */
  feed: boolean | null;
  installed: { name: string; version: string }[];
  items: UpdateItem[];
  /** Plain-language reason the check could not complete, if it could not. */
  problem: string;
}

interface Exec { code: number; stdout: string; stderr: string; }
async function run(command: string, params: string[], timeoutMs = 15_000, client: UbusClient = defaultUbusClient): Promise<Exec> {
  const r = await execFile(command, params, { timeoutMs }, client);
  return { code: r.code ?? -1, stdout: r.stdout, stderr: r.stderr }; // no exit status is not success
}

// `apk list --installed` -> "flux-full-0.1.16-r1 noarch {flux} (GPL-3.0-or-later) [installed]"
function parseApkInstalled(out: string) { // capture groups 1 and 2 are mandatory
  return out.split('\n').map((l) => l.trim().match(/^(flux(?:-full|-mesh)?)-(\d\S*)\s/)).filter((m): m is RegExpMatchArray => !!m && OURS.includes(m[1]!))
    .map((m) => ({ name: m[1]!, version: m[2]! }));
}
// `apk list --upgradable` -> "flux-0.1.17-r1 noarch {…} (…) [upgradable from: flux-0.1.16-r1]"
export function parseApkUpgradable(out: string): UpdateItem[] {
  const items: UpdateItem[] = [];
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(flux(?:-full|-mesh)?)-(\d\S*)\s.*\[upgradable from:\s*(\S+?)\]/); // groups 1-3 are mandatory when the regex matches
    if (m && m[3]!.startsWith(m[1]! + '-')) items.push({ name: m[1]!, to: m[2]!, from: m[3]!.slice(m[1]!.length + 1) });
  }
  return items;
}

async function installed(client: UbusClient = defaultUbusClient): Promise<{ pm: PackageManager | null; list: { name: string; version: string }[] }> {
  for (const args of [['list', '--installed'], ['list', '-I']]) {
    try {
      const a = await run('apk', args, 15_000, client);
      if (a.code === 0 && a.stdout.trim()) return { pm: 'apk', list: parseApkInstalled(a.stdout) };
    } catch { /* try the next form */ }
  }
  return { pm: null, list: [] };
}

/** Whether the Flux feed is set up (the README's install steps add it). */
async function feedConfigured(client: UbusClient = defaultUbusClient): Promise<boolean | null> {
  const paths = ['/etc/apk/repositories.d/flux.list', '/etc/apk/repositories'];
  let sawReadable = false;
  let allAbsent = true;
  for (const path of paths) {
    try {
      const data = await readFileText(path, client);
      sawReadable = true;
      allAbsent = false;
      const lines = data.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
      if (lines.some((l) => /flux/i.test(l))) return true;
    } catch (e) {
      if (errorCode(e) !== 4) allAbsent = false;
    }
  }
  return sawReadable || allAbsent ? false : null;
}

/**
 * Refresh the package lists (this contacts the internet, so it only runs when
 * the person asks) and report which Flux packages have a newer version.
 */
export async function checkForUpdate(client: UbusClient = defaultUbusClient): Promise<UpdateCheck> {
  const { pm, list } = await installed(client);
  const base: UpdateCheck = { pm, feed: null, installed: list, items: [], problem: '' };
  if (!pm) return { ...base, problem: 'Could not find apk on the router (OpenWrt 25.12+ is required).' };

  base.feed = await feedConfigured(client);
  if (base.feed === false) return base;

  let refreshed: Exec;
  try {
    refreshed = await run(pm, ['update'], 45_000, client);
  } catch (e) {
    const why = errorCode(e) === 6
      ? 'This router does not allow updating from the web interface yet. Update once from the command line; later updates can be done here.'
      : errorCode(e) === 7
        ? 'The router took too long to reach the package feed. Check its internet connection and try again.'
        : 'Could not refresh the package list from the router.';
    return { ...base, problem: why };
  }

  const up = await run(pm, ['list', '--upgradable'], 15_000, client);
  base.items = parseApkUpgradable(up.stdout).filter((i) => list.some((p) => p.name === i.name));
  // A failed refresh with nothing to offer is "could not check", not "up to date".
  if (!base.items.length && refreshed.code !== 0) {
    base.problem = 'Could not reach the package feed. Check that the router is online and try again.';
  }
  return base;
}

// apk: `add --upgrade`, not `upgrade`. A package installed from a downloaded
// .apk file is pinned in /etc/apk/world to that exact file, and `apk upgrade
// <name>` then silently does nothing; `add --upgrade` replaces the pin with the
// feed's version. (Only already-installed names are ever passed here.)
function upgradeArgs(name: string): string[] {
  return ['add', '--upgrade', name];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * flux-mesh up to 0.3.1 restarts rpcd while it installs, and that drops every session. Sign in again with the
 * password typed at login (memory only), so the update can be followed. False = still signed out.
 */
async function signInAgain(client: UbusClient): Promise<boolean> {
  if (client.targetIp) {
    if (getBeaconAuthState(client.targetIp).authenticated) return true;
    return (await autoAuthenticateBeacons([client.targetIp], true)).succeeded.length > 0;
  }
  if (!get(reloginRequired)) return true;
  const creds = getVolatileAuthCreds();
  if (!creds) return false;
  return client.login(creds.username, creds.password).then(
    () => true,
    () => false // rpcd still coming back
  );
}

/**
 * Upgrade the given packages one at a time, the core package last (it replaces
 * the files of the page that is running this). The install scripts of the core
 * and mesh packages reload rpcd, which drops (or never sends) the reply to the
 * very call that started them, so each step is judged by reading the installed
 * version back, not by the call's result.
 */
export async function applyUpdate(
  check: UpdateCheck,
  onStep: (msg: string) => void = () => {},
  client: UbusClient = defaultUbusClient
): Promise<void> {
  const pm = check.pm;
  if (!pm) throw new Error(tr('update.noPackageManager', 'No package manager'));
  const order = [...check.items].sort((a, b) => Number(a.name === 'flux') - Number(b.name === 'flux'));
  for (const item of order) {
    onStep(`Updating ${item.name} to ${item.to}…`);
    // Start the upgrade but do not wait on its reply: when the package's install
    // script reloads rpcd, uhttpd can leave this request hanging forever.
    let finished: Exec | 'lost' | null = null;
    run(pm, upgradeArgs(item.name), 15_000, client).then((r) => (finished = r), () => (finished = 'lost'));

    // Watch the installed version instead. Give up ~10 s after the command has
    // reported back without the version changing, or after ~90 s in any case.
    let done = false;
    let graceLeft = 5;
    let signedIn = true;
    for (let i = 0; i < 45 && !done && graceLeft > 0; i++) {
      await sleep(2000);
      try {
        // A read sent while rpcd is reloading can hang as well; never wait on one for long.
        const state = await Promise.race([installed(client), sleep(6000).then(() => null)]);
        const now = state?.list.find((p) => p.name === item.name);
        done = !!now && now.version === item.to;
        if (state && !state.pm) {
          const was = signedIn;
          signedIn = await Promise.race([signInAgain(client), sleep(6000).then(() => false)]);
          if (signedIn && !was) graceLeft = 5; // only now can the result be read
        }
      } catch { /* rpcd still coming back */ }
      if (finished !== null) graceLeft--;
    }
    if (!done && !signedIn) {
      throw new Error(tr('update.signedOutMeanwhile', 'The router signed Flux out while {name} was updating, so the result is not known yet. Sign in again, then check for updates.', { name: item.name }));
    }
    const f = finished as Exec | 'lost' | null;
    const detail = f && f !== 'lost' && f.code !== 0 ? (f.stderr || f.stdout).trim().split('\n').slice(-2).join(' ') : '';
    if (!done) throw new Error(tr('update.didNotUpdate', '{name} did not update{v}', { name: item.name, v: detail ? `: ${detail}` : '. Check the router\'s internet connection and try again.' }));
  }
}

export interface FluxUpdateStore {
  check: UpdateCheck | null;
  checkedAt: number | null;
  checking: boolean;
  error: string;
}

export function shouldAutoCheckUpdate(lastCheckedAt: number | null | undefined, now = Date.now()): boolean {
  if (lastCheckedAt == null || !Number.isFinite(lastCheckedAt) || lastCheckedAt <= 0) return true;
  if (lastCheckedAt > now + 60_000) return true; // clock jumped backwards
  return now - lastCheckedAt >= AUTO_UPDATE_INTERVAL_MS;
}

function currentAppVersion(): string {
  return typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '';
}

function loadCachedCheck(): { check: UpdateCheck | null; checkedAt: number | null } {
  try {
    const raw = localStorage.getItem(UPDATE_CACHE_KEY);
    if (!raw) return { check: null, checkedAt: null };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.checkedAt !== 'number' || !parsed.check) {
      return { check: null, checkedAt: null };
    }
    if (parsed.appVersion && currentAppVersion() && parsed.appVersion !== currentAppVersion()) {
      return { check: null, checkedAt: null };
    }
    return { check: parsed.check as UpdateCheck, checkedAt: parsed.checkedAt };
  } catch {
    return { check: null, checkedAt: null };
  }
}

function saveCachedCheck(checkedAt: number, check: UpdateCheck | null) {
  try {
    if (!check || check.problem) return;
    localStorage.setItem(
      UPDATE_CACHE_KEY,
      JSON.stringify({ appVersion: currentAppVersion(), checkedAt, check })
    );
  } catch { /* storage unavailable */ }
}

const initialCache = typeof localStorage !== 'undefined' ? loadCachedCheck() : { check: null, checkedAt: null };

export const fluxUpdateState = writable<FluxUpdateStore>({
  check: initialCache.check,
  checkedAt: initialCache.checkedAt,
  checking: false,
  error: ''
});

let inFlightCheck: Promise<UpdateCheck> | null = null;
let autoScheduleHook: (() => void) | null = null;
let backoffUntil = 0;

/** Run `checkForUpdate()`, deduplicating concurrent callers and starting a fresh 12h cache countdown. */
export async function refreshFluxUpdateCheck(opts: { skipFleetSync?: boolean } = {}): Promise<UpdateCheck> {
  if (inFlightCheck) return inFlightCheck;
  fluxUpdateState.update((s) => ({ ...s, checking: true, error: '' }));
  inFlightCheck = (async () => {
    try {
      const check = await checkForUpdate();
      const now = Date.now();
      if (check.problem) {
        backoffUntil = now + 30 * 60 * 1000;
      } else {
        backoffUntil = 0;
        saveCachedCheck(now, check);
      }
      fluxUpdateState.set({ check, checkedAt: check.problem ? null : now, checking: false, error: '' });
      autoScheduleHook?.();
      if (!opts.skipFleetSync) {
        void syncFleetCheckSnapshots({ forceRefresh: false }).catch(() => {});
      }
      return check;
    } catch {
      backoffUntil = Date.now() + 30 * 60 * 1000;
      fluxUpdateState.update((s) => ({ ...s, checking: false, error: 'Could not check for updates.' }));
      autoScheduleHook?.();
      throw new Error(tr('update.couldNotCheckForUpdates', 'Could not check for updates.'));
    } finally {
      inFlightCheck = null;
    }
  })();
  return inFlightCheck;
}

/** Always check the package feed for the latest Flux release first, then upgrade immediately if newer. */
export async function checkAndApplyLatestUpdate(
  onStep: (msg: string) => void = () => {}
): Promise<{ updated: boolean; check: UpdateCheck }> {
  onStep('Checking for latest Flux update…');
  const latest = await refreshFluxUpdateCheck();
  if (latest.problem) throw new Error(latest.problem);
  if (latest.feed === false) throw new Error(tr('update.theFluxPackageFeedIs', 'The Flux package feed is not configured on this router yet.'));
  if (!latest.items.length) return { updated: false, check: latest };
  await applyUpdate(latest, onStep);
  const doneCheck: UpdateCheck = {
    ...latest,
    installed: latest.installed.map((p) => {
      const hit = latest.items.find((it) => it.name === p.name);
      return hit ? { ...p, version: hit.to } : p;
    }),
    items: []
  };
  const now = Date.now();
  backoffUntil = 0;
  saveCachedCheck(now, doneCheck);
  fluxUpdateState.set({ check: doneCheck, checkedAt: now, checking: false, error: '' });
  autoScheduleHook?.();
  return { updated: true, check: doneCheck };
}

/**
 * Background 12-hour update check scheduler:
 * - If nothing is cached in localStorage, checks immediately and starts a fresh 12h countdown in localStorage.
 * - Otherwise waits until 12h have elapsed from the cached timestamp, then checks and resets the 12h countdown.
 */
export function startAutoUpdateLoop(): () => void {
  if (typeof window === 'undefined') return () => {};
  let nextTimer: ReturnType<typeof setTimeout> | undefined;

  const scheduleNext = () => {
    if (nextTimer) clearTimeout(nextTimer);
    const now = Date.now();
    if (now < backoffUntil) {
      nextTimer = setTimeout(maybeRun, Math.max(1000, backoffUntil - now));
      return;
    }
    const cached = loadCachedCheck();
    const checkedAt = cached.checkedAt;
    if (shouldAutoCheckUpdate(checkedAt, now)) {
      maybeRun();
      return;
    }
    const remaining = Math.max(1000, (checkedAt! + AUTO_UPDATE_INTERVAL_MS) - now);
    // Re-check every 30 min at most so laptop sleep/clock drift still fires promptly after 12h.
    nextTimer = setTimeout(maybeRun, Math.min(remaining, 30 * 60 * 1000));
  };

  const maybeRun = () => {
    if (typeof document !== 'undefined' && document.hidden) {
      scheduleNext();
      return;
    }
    if (get(session).readOnly || get(rebootingState).active) {
      scheduleNext();
      return;
    }
    const now = Date.now();
    if (now < backoffUntil) {
      scheduleNext();
      return;
    }
    const st = get(fluxUpdateState);
    if (st.checking) return;
    const cached = loadCachedCheck();
    if (!shouldAutoCheckUpdate(cached.checkedAt, now)) {
      scheduleNext();
      return;
    }
    void refreshFluxUpdateCheck().catch(() => { /* silent background check */ });
  };

  autoScheduleHook = scheduleNext;

  // Immediate check when nothing is in localStorage (or cached entry is ≥12h old); otherwise hydrate fleet & schedule countdown.
  if (shouldAutoCheckUpdate(loadCachedCheck().checkedAt)) {
    maybeRun();
  } else {
    scheduleNext();
    if (!get(session).readOnly && !get(rebootingState).active) {
      void syncFleetCheckSnapshots({ forceRefresh: false }).catch(() => {});
    }
  }

  const onVis = () => { if (!document.hidden) maybeRun(); };
  document.addEventListener('visibilitychange', onVis);
  return () => {
    if (nextTimer) clearTimeout(nextTimer);
    if (autoScheduleHook === scheduleNext) autoScheduleHook = null;
    document.removeEventListener('visibilitychange', onVis);
  };
}

// ---- Multi-AP Fleet Flux Updates -------------------------------------------

export interface FleetRouterUpdateStatus {
  ip: string;
  name: string;
  role: 'gateway' | 'adopt' | 'monitor';
  authenticated: boolean;
  installedVersion: string;
  availableVersion: string;
  hasUpdate: boolean;
  feedMissing: boolean;
  check: UpdateCheck | null;
  checkedAt: number | null;
  problem: string;
  mdnsHint: boolean;
}

export interface FleetUpdateState {
  routers: FleetRouterUpdateStatus[];
  checking: boolean;
  checkedAt: number | null;
  updating: boolean;
  progressMsg: string;
  error: string;
}

export interface FleetApplyResult {
  beaconSucceeded: string[];
  beaconFailed: { ip: string; name: string; error: string }[];
  gatewayUpdated: boolean;
  gatewayError?: string | undefined;
}

/** Compare OpenWrt/apk version strings numerically (e.g. '0.1.4-r1' vs '0.1.0-r1'). */
export function compareApkVersions(a: string, b: string): number {
  const parse = (s: string) => {
    const clean = String(s || '').trim().replace(/^v/i, '');
    const [verPart = '', relPart = '0'] = clean.split(/-r?/);
    const nums = verPart.split('.').map((x) => Number.parseInt(x, 10) || 0);
    const rel = Number.parseInt(relPart, 10) || 0;
    return [...nums, rel];
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

const fluxVersionOf = (check: UpdateCheck): string => check.installed.find((i) => i.name === 'flux')?.version ?? '';

/** Is version `a` newer than `b`? The apk release (-r1) counts only when both have one; unknown is never newer. */
function isNewerVersion(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bare = (v: string) => v.replace(/-r\d+$/, '');
  return a.includes('-r') && b.includes('-r') ? compareApkVersions(a, b) > 0 : compareApkVersions(bare(a), bare(b)) > 0;
}

function loadBeaconUpdateCache(): Record<string, { check: UpdateCheck; checkedAt: number }> {
  try {
    const raw = localStorage.getItem(FLEET_UPDATE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveBeaconUpdateCache(cache: Record<string, { check: UpdateCheck; checkedAt: number }>) {
  try {
    localStorage.setItem(FLEET_UPDATE_CACHE_KEY, JSON.stringify(cache));
  } catch { /* storage unavailable */ }
}

export const fleetUpdateState = writable<FleetUpdateState>({
  routers: [],
  checking: false,
  checkedAt: null,
  updating: false,
  progressMsg: '',
  error: ''
});

function buildGatewayStatus(st: FluxUpdateStore): FleetRouterUpdateStatus {
  const gwTarget = st.check?.items.find((i) => i.name === 'flux') ?? st.check?.items[0] ?? null;
  const inst = st.check?.installed.find((i) => i.name === 'flux')?.version || st.check?.installed[0]?.version || currentAppVersion();
  return {
    ip: 'gateway',
    name: 'Gateway',
    role: 'gateway',
    authenticated: true,
    installedVersion: inst || currentAppVersion(),
    availableVersion: gwTarget?.to || '',
    hasUpdate: Boolean(gwTarget),
    feedMissing: st.check?.feed === false,
    check: st.check,
    checkedAt: st.checkedAt,
    problem: st.check?.problem || '',
    mdnsHint: false
  };
}

let inFlightFleetCheck: Promise<FleetUpdateState> | null = null;
let inFlightFleetSync: Promise<FleetUpdateState> | null = null;

async function syncFleetCheckSnapshots(opts: { forceRefresh?: boolean } = {}): Promise<FleetUpdateState> {
  if (inFlightFleetSync && !opts.forceRefresh) return inFlightFleetSync;
  const runSync = (async () => {
    const forceRefresh = Boolean(opts.forceRefresh);
    fleetUpdateState.update((s) => ({ ...s, checking: true, error: '' }));
  const now = Date.now();
  const cache = typeof localStorage !== 'undefined' ? loadBeaconUpdateCache() : {};

  let gwHostname = 'Gateway';
  let gwIp = OPENWRT_LAN_IP;
  let rawNodes: MeshNode[] = [];

  try {
    const [boardRes, lanRes, nodesRes] = await Promise.all([
      callChecked(BoardInfo, 'system', 'board').catch(() => null),
      getUciSection('network', 'lan').catch((): UciSection => ({})),
      callChecked(MeshNodes, 'flux.mesh', 'nodes', { refresh: false }).catch(() => ({ nodes: [] }))
    ]);
    if (boardRes?.hostname) gwHostname = boardRes.hostname;
    if (lanRes.ipaddr) gwIp = String(lanRes.ipaddr).split('/')[0]!; // split() always yields at least one element
    rawNodes = nodesRes.nodes;
  } catch { /* non-mesh standalone or unreachable */ }

  const remoteNodes = rawNodes.filter((n) => n && !n.self && n.role !== 'controller' && n.ip);
  const remoteIps = remoteNodes.map((n) => String(n.ip).trim()).filter(Boolean);
  if (remoteIps.length) {
    await autoAuthenticateBeacons(remoteIps).catch(() => {});
  }

  const gwRes: FluxUpdateStore = get(fluxUpdateState);
  const gwRow = buildGatewayStatus(gwRes);
  gwRow.ip = gwIp;
  gwRow.name = gwHostname;

  const latestKnownVer = gwRow.availableVersion || gwRow.installedVersion || currentAppVersion();
  const beaconRows: FleetRouterUpdateStatus[] = [];

  await Promise.all(
    remoteNodes.map(async (n) => {
      const ip = String(n.ip).trim();
      const name = String(n.name || ip);
      const role: 'adopt' | 'monitor' = n.mode === 'monitor' ? 'monitor' : 'adopt';
      const mdnsVer = String(n.flux_version || '').trim();
      const auth = getBeaconAuthState(ip);

      const saved = cache[ip];
      // The node itself reports a newer Flux than the saved check: it was updated since, so check again.
      const cachedEntry = saved && isNewerVersion(mdnsVer, fluxVersionOf(saved.check)) ? undefined : saved;
      let check: UpdateCheck | null = cachedEntry?.check ?? null;
      let checkedAt: number | null = cachedEntry?.checkedAt ?? null;

      if (auth.authenticated && (forceRefresh || shouldAutoCheckUpdate(checkedAt, now))) {
        try {
          check = await checkForUpdate(getBeaconClient(ip));
          checkedAt = check.problem ? checkedAt : Date.now();
          if (!check.problem) cache[ip] = { check, checkedAt: checkedAt! }; // set to Date.now() on the previous line when no problem
        } catch {
          /* keep cached or mdns hint */
        }
      }

      const bTarget = check?.items.find((i) => i.name === 'flux') ?? check?.items[0] ?? null;
      const bInst = check?.installed.find((i) => i.name === 'flux')?.version || check?.installed[0]?.version || mdnsVer;
      const hintNewer = !bTarget && Boolean(mdnsVer && latestKnownVer && compareApkVersions(latestKnownVer, mdnsVer) > 0);
      const hasUpdate = Boolean(bTarget) || hintNewer;

      beaconRows.push({
        ip,
        name,
        role,
        authenticated: auth.authenticated,
        installedVersion: bInst,
        availableVersion: bTarget?.to || (hintNewer ? latestKnownVer : ''),
        hasUpdate,
        feedMissing: check?.feed === false,
        check,
        checkedAt,
        problem: check?.problem || '',
        mdnsHint: hintNewer
      });
    })
  );

  saveBeaconUpdateCache(cache);
  beaconRows.sort((a, b) => a.name.localeCompare(b.name));
  const nextState: FleetUpdateState = {
    routers: [gwRow, ...beaconRows],
    checking: false,
    checkedAt: Date.now(),
    updating: get(fleetUpdateState).updating,
    progressMsg: get(fleetUpdateState).progressMsg,
    error: ''
  };
  fleetUpdateState.set(nextState);
  return nextState;
  })();
  inFlightFleetSync = runSync;
  try {
    return await runSync;
  } finally {
    if (inFlightFleetSync === runSync) inFlightFleetSync = null;
  }
}

/** Check Gateway + all discovered Adopted/Monitored APs (using 12h cache unless forceRefresh). */
export async function refreshFleetUpdateChecks(opts: { forceRefresh?: boolean } = {}): Promise<FleetUpdateState> {
  if (inFlightFleetCheck && !opts.forceRefresh) return inFlightFleetCheck;
  inFlightFleetCheck = (async () => {
    try {
      if (opts.forceRefresh || shouldAutoCheckUpdate(get(fluxUpdateState).checkedAt)) {
        await refreshFluxUpdateCheck({ skipFleetSync: true }).catch(() => {});
      }
      return await syncFleetCheckSnapshots(opts);
    } finally {
      inFlightFleetCheck = null;
    }
  })();
  return inFlightFleetCheck;
}

/**
 * Update selected fleet routers safely in rollout order:
 * 1. Update all selected Beacons (Adopted AP + Monitored AP) first in parallel.
 * 2. Update Gateway LAST so its page reload never interrupts in-progress Beacon upgrades.
 */
/** A node is back once its mesh service answers again after the update reloaded rpcd. */
function waitForBeaconBack(client: UbusClient, budgetMs = 120_000): Promise<boolean> {
  return pollUntil(async () => (await signInAgain(client)) && Boolean(await client.call('flux.mesh', 'status', {}, { retries: 0, timeoutMs: TIMEOUT_MS.meshStatus })), budgetMs);
}

/**
 * Updates every node first, then the Gateway last, and only once every node that was updated is
 * answering again: a Gateway on a newer Flux than a node that never came back could no longer be
 * used to repair that node.
 */
export async function applyFleetUpdates(
  targets: { ip: string; name: string; role: 'gateway' | 'adopt' | 'monitor' }[],
  onStep: (msg: string) => void = () => {},
  opts: { backOnlineMs?: number; /** Update the Gateway even though a node's update was attempted and failed. */ overrideHold?: boolean } = {}
): Promise<FleetApplyResult> {
  const beaconTargets = targets.filter((t) => t.role !== 'gateway');
  const gwTarget = targets.find((t) => t.role === 'gateway');

  fleetUpdateState.update((s) => ({ ...s, updating: true, progressMsg: 'Preparing updates…', error: '' }));
  const cache = typeof localStorage !== 'undefined' ? loadBeaconUpdateCache() : {};
  const beaconSucceeded: string[] = [];
  const beaconFailed: { ip: string; name: string; error: string }[] = [];
  const notBack: string[] = [];
  const attemptedFailed: string[] = [];

  try {
    if (beaconTargets.length) {
      const msg = `Updating ${beaconTargets.length} beacon${beaconTargets.length === 1 ? '' : 's'} first…`;
      onStep(msg);
      fleetUpdateState.update((s) => ({ ...s, progressMsg: msg }));

      await Promise.all(
        beaconTargets.map(async (b) => {
          if (!getBeaconAuthState(b.ip).authenticated) {
            beaconFailed.push({ ip: b.ip, name: b.name, error: 'Sign in required' });
            return;
          }
          const bClient = getBeaconClient(b.ip);
          let attempted = false;
          try {
            onStep(`${b.name}: Checking package feed…`);
            const fresh = await checkForUpdate(bClient);
            if (fresh.problem) {
              beaconFailed.push({ ip: b.ip, name: b.name, error: fresh.problem });
              return;
            }
            if (fresh.feed === false) {
              beaconFailed.push({ ip: b.ip, name: b.name, error: 'Feed not configured (/etc/apk/repositories.d/flux.list)' });
              return;
            }
            if (!fresh.items.length) {
              cache[b.ip] = { check: fresh, checkedAt: Date.now() };
              beaconSucceeded.push(b.ip);
              return;
            }
            attempted = true;
            delete cache[b.ip]; // whatever happens now, the old result is out of date
            await applyUpdate(fresh, (stepMsg) => {
              const full = `${b.name}: ${stepMsg}`;
              onStep(full);
              fleetUpdateState.update((s) => ({ ...s, progressMsg: full }));
            }, bClient);
            onStep(`${b.name}: Waiting for it to come back online…`);
            if (!(await waitForBeaconBack(bClient, opts.backOnlineMs))) {
              notBack.push(b.name);
              attemptedFailed.push(b.name);
              beaconFailed.push({ ip: b.ip, name: b.name, error: 'Updated, but it has not come back online yet' });
              return;
            }
            const doneCheck: UpdateCheck = {
              ...fresh,
              installed: fresh.installed.map((p) => {
                const hit = fresh.items.find((it) => it.name === p.name);
                return hit ? { ...p, version: hit.to } : p;
              }),
              items: []
            };
            cache[b.ip] = { check: doneCheck, checkedAt: Date.now() };
            beaconSucceeded.push(b.ip);
          } catch (e) {
            if (attempted) attemptedFailed.push(b.name);
            beaconFailed.push({ ip: b.ip, name: b.name, error: errorText(e, tr('update.updateFailed', 'Update failed')) });
          }
        })
      );
      saveBeaconUpdateCache(cache);
    }

    let gatewayUpdated = false;
    let gatewayError: string | undefined;
    if (gwTarget && notBack.length) {
      gatewayError = `Gateway not updated: waiting for ${notBack.join(', ')} to come back online. Update the Gateway once ${notBack.length === 1 ? 'it is' : 'they are'} back.`;
      onStep(gatewayError);
    } else if (gwTarget && attemptedFailed.length && !opts.overrideHold) {
      gatewayError = `Gateway not updated: the update failed on ${attemptedFailed.join(', ')}. Fix that first, or update the Gateway anyway.`;
      onStep(gatewayError);
    } else if (gwTarget) {
      const gwMsg = 'Updating Gateway last…';
      onStep(gwMsg);
      fleetUpdateState.update((s) => ({ ...s, progressMsg: gwMsg }));
      try {
        const res = await checkAndApplyLatestUpdate((stepMsg) => {
          const full = `Gateway: ${stepMsg}`;
          onStep(full);
          fleetUpdateState.update((s) => ({ ...s, progressMsg: full }));
        });
        gatewayUpdated = res.updated;
      } catch (e) {
        gatewayError = errorText(e, tr('update.gatewayUpdateFailed', 'Gateway update failed'));
      }
    }

    await syncFleetCheckSnapshots({ forceRefresh: false }).catch(() => {});
    return { beaconSucceeded, beaconFailed, gatewayUpdated, gatewayError };
  } finally {
    fleetUpdateState.update((s) => ({ ...s, updating: false, progressMsg: '' }));
  }
}

/** Combined live update count across Gateway + all known Beacons for Topbar, Sidebar, Software & Beacons. */
export const pendingUpdateSummary = derived([fluxUpdateState, fleetUpdateState], ([$gw, $fleet]) => {
  const gwHasUpdate = Boolean($gw.check && $gw.check.items.length > 0);
  const gwTarget = $gw.check?.items.find((i) => i.name === 'flux') ?? $gw.check?.items[0] ?? null;
  const beaconRouters = $fleet.routers.filter((r) => r.role !== 'gateway' && r.hasUpdate);
  const count = (gwHasUpdate ? 1 : 0) + beaconRouters.length;
  const latestVersion = gwTarget?.to || beaconRouters.find((b) => b.availableVersion)?.availableVersion || '';
  return {
    gwHasUpdate,
    beaconCount: beaconRouters.length,
    totalCount: count,
    latestVersion,
    pendingRouters: [
      ...(gwHasUpdate
        ? ($fleet.routers.find((r) => r.role === 'gateway')
          ? [$fleet.routers.find((r) => r.role === 'gateway')!]
          : [{
              ip: 'gateway',
              name: 'Gateway',
              role: 'gateway' as const,
              authenticated: true,
              installedVersion: currentAppVersion(),
              availableVersion: gwTarget?.to || '',
              hasUpdate: true,
              feedMissing: false,
              check: $gw.check,
              checkedAt: $gw.checkedAt,
              problem: '',
              mdnsHint: false
            }])
        : []),
      ...beaconRouters
    ]
  };
});
