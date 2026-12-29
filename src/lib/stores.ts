import { derived, writable } from 'svelte/store';
import { guardNavigation, hasUnsavedChanges, tabGuards } from './unsaved';
import { addressOf, locatePage, openHubTab, pageMetaFor, type Place } from './nav';
import type { DeviceKind } from './clients';
import { splitHandoff } from './handoff';

// ---- Theme (light default, dark = Merlin look) -----------------------------
export type Theme = 'light' | 'dark';

function readTheme(): Theme {
  try {
    localStorage.removeItem('untangled-theme'); // left by the app Flux started from; nothing uses it
    const t = localStorage.getItem('flux-theme');
    if (t === 'light' || t === 'dark') return t;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
  } catch { /* storage may be unavailable (Node shims in lib-checks, etc.) */ }
  return 'light';
}

export const theme = writable<Theme>(readTheme());
theme.subscribe((t) => {
  try { document.documentElement.setAttribute('data-theme', t); } catch { /* ignore */ }
  try { localStorage.setItem('flux-theme', t); } catch { /* ignore */ }
});
export function toggleTheme() {
  theme.update((t) => (t === 'dark' ? 'light' : 'dark'));
}

// ---- Session & Role --------------------------------------------------------
export interface SessionState {
  username: string | null;
  readOnly?: boolean;
}
export const session = writable<SessionState>({ username: null, readOnly: false });

/** True when a session expires while the user is already inside the shell:
 *  renders a non-destructive Re-Login Modal over Shell so unsaved form state survives. */
export const reloginRequired = writable<boolean>(false);
/** Why the user was sent back to the sign-in screen (shown there once). */
export const signInNotice = writable<string>('');

/** Live router reachability indicator; drives the global "Router unreachable" banner. */
export const routerReachable = writable<boolean>(true);

/** Dismissible plain-HTTP warning banner state (reset per tab). */
export const httpWarnDismissed = writable<boolean>(false);

/** Staged UCI change counter (updated by ubus.ts / uciTx.ts). */
export const stagedCount = writable<number>(0);

/** Configs with uncommitted UCI changes staged outside Flux (e.g. LuCI or SSH). */
export const externalUciConfigs = writable<string[]>([]);

/** The Setup Wizard is staging and applying its own changes: the unsaved-changes bar stays away meanwhile. */
export const wizardSaving = writable<boolean>(false);

/** Active reboot-waiting state: true while polling for the router to come back online. */
export const rebootingState = writable<{ active: boolean; startedAt: number; reason: string }>({
  active: false,
  startedAt: 0,
  reason: ''
});

// ---- Hash routing (#page, #menu/tab, then the tabs inside the page) ------------------------------
function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return '';
  }
}

function parseHash(): Place {
  try {
    // This module loads before ubus.ts strips a session hand-off from the fragment.
    const raw = splitHandoff(location.hash || '').hash.replace(/^#/, '');
    const [id = 'overview', ...parts] = raw.split('/').map(decodePart).filter(Boolean);
    return locatePage(id, parts);
  } catch {
    return { id: 'overview', tab: '', sub: [] };
  }
}

const samePage = (a: Place, b: Place): boolean =>
  a.id === b.id && openHubTab(a.id, a.tab) === openHubTab(b.id, b.tab);

let cur = parseHash();
export const route = writable<string>(cur.id);
export const routeTab = writable<string>(cur.tab);
/** Open tabs inside the page, outermost first. Read it with the helpers of subTabs.ts; change it with goSub. */
export const subPath = writable<string[]>(cur.sub);
/** Title of the current page (see nav.pageMetaFor). */
export const pageMeta = derived([route, routeTab], ([r, t]) => pageMetaFor(r, t));

function show(next: Place) {
  cur = next;
  route.set(next.id);
  routeTab.set(next.tab);
  subPath.set(next.sub);
}

function commitGo(next: Place, replace = false) {
  const hash = addressOf(next);
  cur = next; // before the address changes: its hashchange is then recognised as our own
  try {
    if (replace) history.replaceState(history.state, '', `#${hash}`);
    else if (location.hash.replace(/^#/, '') !== hash) location.hash = hash;
  } catch { /* ignore */ }
  show(next);
}

/** An address without a page, or a tab without its menu (#guest-wi-fi), is written out in full. */
function tidyAddress() {
  try {
    // A session hand-off is removed by ubus.ts, which has not read it yet.
    if (splitHandoff(location.hash).sid || location.hash === `#${addressOf(cur)}`) return;
    history.replaceState(history.state, '', `#${addressOf(cur)}`);
  } catch { /* no history here (embedded view, tests) */ }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('hashchange', () => {
    const next = parseHash();
    // Also ignores the echo of Flux setting the hash itself (commitGo, or putting it back below).
    if (addressOf(next) === addressOf(cur)) return tidyAddress();
    const guards = samePage(next, cur) ? tabGuards() : undefined;
    if (hasUnsavedChanges(guards)) {
      try {
        location.hash = addressOf(cur);
      } catch { /* ignore */ }
      guardNavigation(() => commitGo(next), guards);
      return;
    }
    show(next);
    tidyAddress();
  });
  tidyAddress();
}

/** Opens a page. `parts`: the hub tab, or the tabs inside the page. Without inner tabs, the open page stays as it is. */
export function go(id: string, ...parts: string[]) {
  const next = locatePage(id, parts.filter(Boolean));
  if (samePage(next, cur) && (!next.sub.length || addressOf(next) === addressOf(cur))) return;
  guardNavigation(() => commitGo(next));
}

let oneStep = false;
/** Runs clicks on inner tabs that belong to a jump already made (a search result): no extra steps for Back. */
export function asOneStep(run: () => void) {
  oneStep = true;
  try {
    run();
  } finally {
    oneStep = false;
  }
}

/**
 * Switches the tabs inside the open page. Each switch is a step for Back. `replace` corrects the address without a
 * step and without asking (the tab is gone, or a new network was just added).
 */
export function goSub(path: readonly string[], opts: { replace?: boolean } = {}) {
  const next: Place = { id: cur.id, tab: openHubTab(cur.id, cur.tab), sub: path.filter(Boolean) };
  if (next.sub.join('/') === cur.sub.join('/')) return;
  if (opts.replace) commitGo(next, true);
  else {
    const merge = oneStep;
    guardNavigation(() => commitGo(next, merge), tabGuards());
  }
}

/** Set by a link to the Wireless Backhaul card: Mesh Wi-Fi scrolls to it once it is shown. */
export const backhaulWanted = writable(false);

// ---- Command palette -------------------------------------------------------
export const paletteOpen = writable(false);

// ---- Device Inspector Drawer (global quick-inspect by MAC or client id) ----
export const inspectedDeviceMac = writable<string | null>(null);

// ---- Parental Controls pre-selection (handed off from Device Inspector) ---
export interface ParentalTarget {
  mac: string;
  name?: string;
  ip?: string;
  kind?: DeviceKind;
}
export const parentalTarget = writable<ParentalTarget | null>(null);

// ---- Cross-screen refresh tick for per-device rules (block/parental/bw/static) ----
export const deviceConfigTick = writable<number>(0);
export function bumpDeviceConfig() {
  deviceConfigTick.update((n) => n + 1);
}

// ---- Multi-AP deep-link state (Overview Topology / Bell -> Beacons / Devices) ----
export const pendingManageBeaconIp = writable<string | null>(null);
export const pendingDevicesApFilter = writable<string | null>(null);
export const pendingHealthTargetIp = writable<string | null>(null);
export const pendingHealthOrigin = writable<{ route: string; tab?: string; beaconIp?: string } | null>(null);

/** Opens the router's Manage page in Beacons. */
export function openManage(ip: string) {
  pendingManageBeaconIp.set(ip);
  go('beacons');
}
