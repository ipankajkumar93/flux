// Package updates for every router Flux manages (U-PKG-UPDATES, approved 2026-12-22).
//
// Only add-on packages are updated from here, one at a time, after a dry run:
//   apk list --upgradable                     what is newer in the feed (with each package's origin)
//   apk add --simulate --upgrade <name>       which packages that update would touch
//   apk add --upgrade <name>                  the update itself
// Firmware parts are never updated here: kernel modules must match the running kernel, and core
// packages (uhttpd, rpcd, dnsmasq, …) restart under the open session. They come with the next
// firmware update. Verified on OpenWrt 25.12.6/25.12.7: lines carry `{feeds/base/…}` for firmware
// parts and `{feeds/packages/…}` / `{feeds/luci/…}` for add-ons; an add-on update can pull in newer
// firmware libraries (luci-base pulled libubox), which the dry run catches.
import { get, writable } from 'svelte/store';
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { execFile } from './exec';
import { isPkgName } from './validate';
import { isEssentialPackage } from './software';
import { BoardInfo, callChecked } from './schemas';
import { shouldAutoCheckUpdate } from './update';
import { errorText } from './errors';

export type PkgKind = 'addon' | 'firmware' | 'flux';

export interface PkgUpdate {
  name: string;
  from: string;
  to: string;
  /** Feed path from apk, e.g. "feeds/packages/net/pbr" ('' when apk gave none). */
  origin: string;
  kind: PkgKind;
}

const FLUX_PKGS = /^flux(?:-full|-mesh)?$/;

/** Where a package gets updated: here (add-on), with the firmware, or by Flux's own updater. */
export function classifyPackage(name: string, origin: string): PkgKind {
  if (FLUX_PKGS.test(name)) return 'flux';
  if (/^kmod-/.test(name) || name === 'kernel' || isEssentialPackage(name)) return 'firmware';
  // Unknown origin: assume the worst (a firmware part), never the other way round.
  if (!origin || origin.startsWith('feeds/base/')) return 'firmware';
  return 'addon';
}

/**
 * `apk list --upgradable` lines:
 * "pbr-1.2.4-r4 noarch {feeds/packages/net/pbr} (AGPL-3.0) [upgradable from: pbr-1.2.3-r1]".
 * Versions never contain spaces; names may contain digits and dashes ("libubox20260213").
 */
export function parseUpgradable(out: string): PkgUpdate[] {
  const items: PkgUpdate[] = [];
  for (const raw of out.split('\n')) {
    const line = raw.trim();
    const m = line.match(/^(\S+)\s+\S+\s+\{([^}]*)\}.*\[upgradable from:\s*(\S+?)\]$/);
    if (!m) continue;
    const [, full, origin, fromFull] = m as unknown as [string, string, string, string];
    const split = splitNameVersion(full);
    if (!split || !fromFull.startsWith(split.name + '-')) continue;
    items.push({
      name: split.name,
      to: split.version,
      from: fromFull.slice(split.name.length + 1),
      origin,
      kind: classifyPackage(split.name, origin)
    });
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

/** "ucode-mod-fs-2026.07.09~b885dd0f-r5" -> ucode-mod-fs + 2026.07.09~b885dd0f-r5. */
export function splitNameVersion(full: string): { name: string; version: string } | null {
  const m = full.match(/^(.+?)-(\d[^\s-]*(?:-r\d+)?)$/);
  if (m) return { name: m[1]!, version: m[2]! };
  const loose = full.match(/^(.+)-(\d\S*)$/); // e.g. "px5g-mbedtls-13" (no -rN)
  return loose ? { name: loose[1]!, version: loose[2]! } : null;
}

/** What `apk add --simulate --upgrade` would do. */
export interface UpdatePlan {
  upgrades: string[];
  installs: string[];
  removals: string[];
}

export function parseSimulation(out: string): UpdatePlan {
  const plan: UpdatePlan = { upgrades: [], installs: [], removals: [] };
  for (const line of out.split('\n')) {
    const m = line
      .trim()
      .match(/^\(\s*\d+\/\d+\)\s+(Upgrading|Downgrading|Installing|Purging|Removing|Replacing)\s+(\S+)/);
    if (!m) continue;
    const name = m[2]!;
    if (m[1] === 'Installing') plan.installs.push(name);
    else if (m[1] === 'Purging' || m[1] === 'Removing') plan.removals.push(name);
    else plan.upgrades.push(name); // a downgrade or replace counts as a change too
  }
  return plan;
}

/**
 * Why a planned update must not run here ('' = safe): it removes packages, or touches firmware
 * parts (judged by the origins in `known`; a name not in that list is judged by name only).
 */
export function planBlocker(plan: UpdatePlan, known: readonly PkgUpdate[]): string {
  if (plan.removals.length) {
    return tr('pkgup.blockRemoves', 'It would remove {list}.', { list: plan.removals.join(', ') });
  }
  // An upgrade of a package missing from the checked list has an unknown origin: refuse it. A new
  // install (a new dependency) has no origin in that list either, so it is judged by name.
  const firmware = [
    ...plan.upgrades.filter((name) => known.find((p) => p.name === name)?.kind !== 'addon'),
    ...plan.installs.filter((name) => classifyPackage(name, 'feeds/packages') !== 'addon')
  ];
  if (firmware.length) {
    return tr('pkgup.blockFirmware', 'It also needs newer firmware parts ({list}). Update the firmware to get it.', {
      list: firmware.join(', ')
    });
  }
  return '';
}

/** Newer OpenWrt release than the router runs? Compares "25.12.6" style versions; '' = unknown. */
export function releaseBehind(running: string, latest: string): boolean {
  const num = (v: string) => {
    const m = v.trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const a = num(running);
  const b = num(latest);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
}

export async function routerRelease(client: UbusClient = defaultUbusClient): Promise<string> {
  const b = await callChecked(BoardInfo, 'system', 'board', {}, {}, client);
  return String(b.release.version ?? '');
}

export interface UpdateList {
  items: PkgUpdate[];
  /** Plain-language reason the list may be incomplete or stale ('' = fresh). */
  problem: string;
}

async function apk(params: string[], timeoutMs: number, client: UbusClient) {
  return execFile('/usr/bin/apk', params, { timeoutMs, retries: 0 }, client);
}

/** Refreshes the feed on the router (it contacts the package server) and lists what is newer. */
export async function listUpdates(client: UbusClient = defaultUbusClient): Promise<UpdateList> {
  let problem = '';
  try {
    const u = await apk(['update'], 60_000, client);
    if (!u.ok) problem = tr('pkgup.feedStale', 'Could not reach the package server; the list may be out of date.');
  } catch (e) {
    problem = errorText(e, tr('pkgup.feedStale', 'Could not reach the package server; the list may be out of date.'));
  }
  const r = await apk(['list', '--upgradable'], 30_000, client);
  if (!r.ok)
    throw new Error(
      tr('pkgup.listFailed', 'Could not read the available updates ({error}).', {
        error: r.stderr.trim() || `exit ${r.code}`
      })
    );
  return { items: parseUpgradable(r.stdout), problem };
}

export interface UpdateOutcome {
  name: string;
  ok: boolean;
  /** Version installed afterwards ('' when it could not be read). */
  version: string;
  message: string;
}

async function installedVersion(name: string, client: UbusClient): Promise<string> {
  const r = await apk(['list', '--installed'], 30_000, client);
  for (const line of r.stdout.split('\n')) {
    const s = splitNameVersion(line.trim().split(/\s+/)[0] ?? '');
    if (s?.name === name) return s.version;
  }
  return '';
}

/**
 * Updates one add-on after a dry run. Refuses firmware parts, Flux's own packages, invalid names
 * and any update that would touch firmware parts or remove packages. Success means the installed
 * version, read back afterwards, is the one the feed offered.
 */
export async function updatePackage(
  item: PkgUpdate,
  known: readonly PkgUpdate[],
  client: UbusClient = defaultUbusClient
): Promise<UpdateOutcome> {
  const fail = (message: string): UpdateOutcome => ({ name: item.name, ok: false, version: '', message });
  if (!isPkgName(item.name)) return fail(tr('software.invalidPackageName', 'Invalid package name'));
  if (classifyPackage(item.name, item.origin) !== 'addon') {
    return fail(tr('pkgup.notHere', 'This is part of the firmware. Update the firmware to get it.'));
  }
  const sim = await apk(['add', '--simulate', '--upgrade', item.name], 60_000, client);
  if (!sim.ok)
    return fail(
      tr('pkgup.simFailed', 'The update could not be planned: {error}', { error: (sim.stderr || sim.stdout).trim() })
    );
  const blocker = planBlocker(parseSimulation(sim.stdout), known);
  if (blocker) return fail(blocker);

  let log: string;
  try {
    const r = await apk(['add', '--upgrade', item.name], 180_000, client);
    log = (r.stderr || r.stdout).trim();
  } catch (e) {
    log = errorText(e, ''); // a lost reply is judged by the version read back below
  }
  const version = await installedVersion(item.name, client).catch(() => '');
  if (version === item.to) return { name: item.name, ok: true, version, message: '' };
  return {
    name: item.name,
    ok: false,
    version,
    message: tr('pkgup.notApplied', 'The update did not finish (still {version}). {log}', {
      version: version || '?',
      log
    })
  };
}

/** Updates the given add-ons one after another (never in parallel: apk holds one lock). */
export async function updatePackages(
  items: readonly PkgUpdate[],
  known: readonly PkgUpdate[],
  client: UbusClient = defaultUbusClient,
  onEach: (o: UpdateOutcome) => void = () => {}
): Promise<UpdateOutcome[]> {
  const out: UpdateOutcome[] = [];
  for (const item of items) {
    const o = await updatePackage(item, known, client).catch((e: unknown): UpdateOutcome => ({
      name: item.name,
      ok: false,
      version: '',
      message: errorText(e, '')
    }));
    out.push(o);
    onEach(o);
  }
  return out;
}

/** The list after updates: what succeeded is no longer waiting. */
export function withoutUpdated(items: readonly PkgUpdate[], done: readonly UpdateOutcome[]): PkgUpdate[] {
  return items.filter((i) => !done.some((o) => o.ok && o.name === i.name));
}

// ---- Daily check for the tab badge (this router only; never contacts openwrt.org) ----

const CACHE_KEY = 'flux-pkg-updates-v1';

export interface PkgUpdateState {
  checkedAt: number | null;
  /** Add-on updates waiting on this router (what the badge counts). */
  addons: number;
  firmware: number;
}

function readCache(): PkgUpdateState {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as Partial<PkgUpdateState> | null;
    if (raw && typeof raw.checkedAt === 'number') {
      return { checkedAt: raw.checkedAt, addons: Number(raw.addons) || 0, firmware: Number(raw.firmware) || 0 };
    }
  } catch {
    /* storage unavailable or damaged: start empty */
  }
  return { checkedAt: null, addons: 0, firmware: 0 };
}

export const pkgUpdateState = writable<PkgUpdateState>(
  typeof localStorage === 'undefined' ? { checkedAt: null, addons: 0, firmware: 0 } : readCache()
);

export function recordPkgUpdates(list: readonly PkgUpdate[], now = Date.now()): void {
  const st: PkgUpdateState = {
    checkedAt: now,
    addons: list.filter((p) => p.kind === 'addon').length,
    firmware: list.filter((p) => p.kind === 'firmware').length
  };
  pkgUpdateState.set(st);
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(st));
  } catch {
    /* private mode: the badge just is not remembered */
  }
}

let inFlight: Promise<void> | null = null;
/** At most once per update interval (like the Flux update check); failures leave the old state. */
export function autoCheckPkgUpdates(client: UbusClient = defaultUbusClient): Promise<void> {
  if (!shouldAutoCheckUpdate(get(pkgUpdateState).checkedAt) || inFlight) return inFlight ?? Promise.resolve();
  inFlight = listUpdates(client)
    .then((l) => recordPkgUpdates(l.items))
    .catch(() => {})
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
