import { derived, get, writable } from 'svelte/store';
import { guardNavigation, hasUnsavedChanges } from './unsaved';
import { pageMetaFor, resolveRoute } from './nav';
import type { DeviceKind } from './clients';
import { splitHandoff } from './handoff';

// ---- Theme (light default, dark = Merlin look) -----------------------------
export type Theme = 'light' | 'dark';

function readTheme(): Theme {
  try {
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

/** Active reboot-waiting state: true while polling for the router to come back online. */
export const rebootingState = writable<{ active: boolean; startedAt: number; reason: string }>({
  active: false,
  startedAt: 0,
  reason: ''
});

// ---- Hash routing (#screen-id or #screen-id/tab) ---------------------------
function parseHash(): { id: string; tab: string } {
  try {
    // This module loads before ubus.ts strips a session hand-off from the fragment.
    const raw = splitHandoff(location.hash || '').hash.replace(/^#/, '');
    if (!raw) return { id: 'map', tab: '' };
    const [id, tab = ''] = raw.split('/');
    return resolveRoute(id || 'map', tab);
  } catch {
    return { id: 'map', tab: '' };
  }
}

const init = parseHash();
export const route = writable<string>(init.id);
export const routeTab = writable<string>(init.tab);
/** Breadcrumb + title of the current page (see nav.pageMetaFor). */
export const pageMeta = derived([route, routeTab], ([r, t]) => pageMetaFor(r, t));

let curRoute = init.id;
let curTab = init.tab;
let curHash = init.tab ? `${init.id}/${init.tab}` : init.id;

/** Page to return to after signing in to a router from elsewhere (see openManageForSignIn below). */
export interface SignInReturn { ip: string; route: string; tab: string }
export const pendingSignInReturn = writable<SignInReturn | null>(null);

function commitGo(id: string, tab = '') {
  // Leaving Beacons any other way abandons the sign-in: never bounce the user back later.
  if (id !== 'beacons') pendingSignInReturn.set(null);
  const nextHash = tab ? `${id}/${tab}` : id;
  curRoute = id;
  curTab = tab;
  curHash = nextHash;
  try {
    if (location.hash.replace(/^#/, '') !== nextHash) {
      location.hash = nextHash;
    }
  } catch { /* ignore */ }
  route.set(id);
  routeTab.set(tab);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('hashchange', () => {
    const p = parseHash();
    const nextHash = p.tab ? `${p.id}/${p.tab}` : p.id;
    // Also ignores the echo of Flux setting the hash itself (commitGo, or putting it back below).
    if (nextHash === curHash) return;
    if (hasUnsavedChanges()) {
      const revertHash = curHash;
      try {
        location.hash = revertHash;
      } catch { /* ignore */ }
      guardNavigation(() => commitGo(p.id, p.tab));
      return;
    }
    curRoute = p.id;
    curTab = p.tab;
    curHash = nextHash;
    route.set(p.id);
    routeTab.set(p.tab);
  });
}

export function go(id: string, tab = '') {
  const target = resolveRoute(id, tab);
  if (target.id === curRoute && target.tab === curTab) return;
  guardNavigation(() => commitGo(target.id, target.tab));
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

// ---- "Sign in to <router>" from any page: Manage opens on Beacons, then the user is sent back ----
/** Opens the router's Manage page (it has the sign-in form) and remembers the page to come back to. */
export function openManageForSignIn(ip: string) {
  pendingSignInReturn.set({ ip, route: curRoute, tab: curTab });
  pendingManageBeaconIp.set(ip);
  go('beacons');
}

/**
 * Goes back to the page that asked for the sign-in, once the user signed in to `ip` or closed its
 * Manage page. Returns false when nothing is pending for that router (normal Beacons use).
 */
export function returnFromSignIn(ip: string): boolean {
  const r = get(pendingSignInReturn);
  if (!r || r.ip !== ip) return false;
  pendingSignInReturn.set(null);
  go(r.route, r.tab);
  return true;
}
