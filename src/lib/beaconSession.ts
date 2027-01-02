// Per-beacon authenticated UbusClient registry + batch sign-in helper.
// Passwords live strictly in volatile JS memory; only non-secret ephemeral rpcd session tokens
// mirror Gateway's `flux-session` inside tab-scoped `sessionStorage` so F5 reload preserves sessions.
import { tr } from './i18n';
import { writable } from 'svelte/store';
import { createUbusClient, getVolatileAuthCreds, registerLogoutHook, type UbusClient } from './ubus';
import { MOCK_ENABLED } from './mockUbus';
import { POLL_MS } from './defaults';
import { t } from './i18n';
import { errorText, errorCode } from './errors';
import { forgetPairing, isUnpaired, pairRouter, pairStateOf } from './meshPairing';

export interface BeaconAuthState {
  ip: string;
  authenticated: boolean;
  readOnly: boolean;
  scheme: 'https' | 'http' | '';
  username: string;
  lastError: string;
  /** Last sign-in failed only because the beacon has no working HTTPS and HTTP was not allowed. */
  httpsRequired?: boolean;
  /** Last sign-in failed because the router refused the username or password. */
  badPassword?: boolean;
}

interface StoredBeaconSession {
  token: string;
  readOnly: boolean;
  scheme: 'https' | 'http' | '';
  username: string;
}

const BEACON_SESSIONS_KEY = 'flux-beacon-sessions';
const BEACON_ALLOW_HTTP_KEY = 'flux-beacon-allow-http';
const BEACON_TRUSTED_KEY = 'flux-beacon-trusted';
/** Routers the person signed in to although they are not paired: the Gateway talks to no others without proof (S-12). */
const BEACON_UNPROVEN_KEY = 'flux-beacon-unproven';

// ---- Tab-scoped per-beacon IP sets (sessionStorage; never persisted to flash) ----
function readIpSet(key: string): Set<string> {
  try {
    if (typeof sessionStorage === 'undefined') return new Set();
    const raw = JSON.parse(sessionStorage.getItem(key) || '[]');
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    return new Set();
  }
}

function setIpInSet(key: string, ip: string, member: boolean): void {
  const set = readIpSet(key);
  if (member) set.add(ip.trim());
  else set.delete(ip.trim());
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (set.size) sessionStorage.setItem(key, JSON.stringify([...set]));
    else sessionStorage.removeItem(key);
  } catch { /* storage unavailable */ }
}

/** Per-beacon "allow unencrypted HTTP" opt-in. */
export function isBeaconHttpAllowed(ip: string): boolean {
  return readIpSet(BEACON_ALLOW_HTTP_KEY).has(ip.trim());
}

export function setBeaconHttpAllowed(ip: string, allowed: boolean): void {
  setIpInSet(BEACON_ALLOW_HTTP_KEY, ip, allowed);
}

/**
 * Beacons the admin confirmed in this tab (typed credentials, or "use my Gateway password").
 * Only these may receive the Gateway's own admin password: any LAN host can announce itself
 * as a mesh node, so being listed proves nothing (S-10).
 */
export function isBeaconTrusted(ip: string): boolean {
  return readIpSet(BEACON_TRUSTED_KEY).has(ip.trim());
}

/** Forget a confirmation (beacon removed: its IP may later belong to another device). */
export function forgetBeaconTrust(ip: string): void {
  setIpInSet(BEACON_TRUSTED_KEY, ip, false);
  setIpInSet(BEACON_UNPROVEN_KEY, ip, false);
  remembered.delete(ip.trim());
}
const clients = new Map<string, UbusClient>();
const states = new Map<string, BeaconAuthState>();
const autoAuthAttempted = new Set<string>();
/**
 * The login that worked for each router, so it stays signed in until logout (user decision 2026-12-27), also with a
 * password of its own. JS memory only, like the Gateway's: a page reload forgets it and only the session token is left.
 */
const remembered = new Map<string, { username: string; password: string }>();

function readStoredSessions(): Record<string, StoredBeaconSession> {
  try {
    if (typeof sessionStorage === 'undefined') return {};
    const raw = sessionStorage.getItem(BEACON_SESSIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoredSessions(map: Record<string, StoredBeaconSession>): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (!Object.keys(map).length) sessionStorage.removeItem(BEACON_SESSIONS_KEY);
    else sessionStorage.setItem(BEACON_SESSIONS_KEY, JSON.stringify(map));
  } catch { /* storage unavailable */ }
}

function saveStoredSession(ip: string, rec: StoredBeaconSession | null): void {
  const map = readStoredSessions();
  if (!rec) delete map[ip];
  else map[ip] = rec;
  writeStoredSessions(map);
}

function hydrateStoredSessions(): void {
  const stored = readStoredSessions();
  for (const [ip, rec] of Object.entries(stored)) {
    if (!rec?.token || !/^[0-9a-f]{32}$/.test(rec.token)) continue;
    if (!states.has(ip)) {
      states.set(ip, {
        ip,
        authenticated: true,
        readOnly: Boolean(rec.readOnly),
        scheme: rec.scheme || '',
        username: rec.username || 'root',
        lastError: ''
      });
    }
  }
}

hydrateStoredSessions();

export const beaconAuthStates = writable<Record<string, BeaconAuthState>>(
  Object.fromEntries([...states.entries()].map(([k, v]) => [k, { ...v }]))
);

function publish() {
  const snap: Record<string, BeaconAuthState> = {};
  for (const [k, v] of states.entries()) snap[k] = { ...v };
  beaconAuthStates.set(snap);
  syncKeepAlive();
}

let keepAliveTimer: ReturnType<typeof setInterval> | undefined;

/** An idle rpcd session ends after 30 minutes. Keep the ones in use alive, as ubus.ts does for the Gateway's. */
function syncKeepAlive(): void {
  const wanted = !MOCK_ENABLED && [...states.values()].some((s) => s.authenticated);
  if (!wanted) {
    if (keepAliveTimer) clearInterval(keepAliveTimer);
    keepAliveTimer = undefined;
    return;
  }
  if (keepAliveTimer || typeof setInterval === 'undefined') return;
  keepAliveTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    void keepBeaconSessions();
  }, POLL_MS.beaconKeepAlive);
  (keepAliveTimer as { unref?: () => void }).unref?.(); // Node (tests) only
}

/** Refresh every beacon session; one that ended (router restarted) is signed in again with its remembered login. */
export async function keepBeaconSessions(): Promise<void> {
  const ips = [...states.values()].filter((s) => s.authenticated).map((s) => s.ip);
  await Promise.all(
    ips.map(async (ip) => {
      try {
        await getBeaconClient(ip).call('session', 'access', {}, { retries: 0 });
      } catch (e) {
        if (errorCode(e) !== 6 && errorCode(e) !== -32002) return; // no answer says nothing about the session
        invalidateBeaconSession(ip);
        await autoAuthenticateBeacons([ip]);
      }
    })
  );
}

export function getBeaconClient(ip: string): UbusClient {
  const clean = ip.trim();
  let c = clients.get(clean);
  if (!c) {
    const stored = readStoredSessions()[clean];
    c = createUbusClient({
      targetIp: clean,
      ...(stored?.token
        ? { initialSession: { token: stored.token, readOnly: stored.readOnly, scheme: stored.scheme } }
        : {}),
      allowHttp: () => isBeaconHttpAllowed(clean),
      allowUnproven: () => pairStateOf(clean) !== 'yes' && readIpSet(BEACON_UNPROVEN_KEY).has(clean),
      onSessionExpired: (expiredIp) => {
        saveStoredSession(expiredIp, null);
        autoAuthAttempted.delete(expiredIp);
        const cur = states.get(expiredIp);
        if (cur) {
          states.set(expiredIp, { ...cur, authenticated: false, lastError: 'Session expired. Sign in again.' });
          publish();
        }
      }
    });
    clients.set(clean, c);
  }
  return c;
}

export function getBeaconAuthState(ip: string): BeaconAuthState {
  const clean = ip.trim();
  return states.get(clean) ?? {
    ip: clean,
    authenticated: false,
    readOnly: false,
    scheme: '',
    username: '',
    lastError: ''
  };
}

/** Signed in and proved to be one of this Gateway's: settings and copies may be sent to it. */
export const mayReceive = (ip: string): boolean => getBeaconAuthState(ip).authenticated && !isUnpaired(ip);

const pairingTried = new Set<string>();
/** Pair the routers among these that the person is already signed in to, once each until the next sign-in. */
export async function pairSignedIn(ips: string[]): Promise<void> {
  const todo = ips
    .map((ip) => ip.trim())
    .filter((ip) => pairStateOf(ip) === 'no' && !pairingTried.has(ip) && getBeaconAuthState(ip).authenticated);
  await Promise.all(
    todo.map((ip) => {
      pairingTried.add(ip);
      return pairRouter(ip, getBeaconClient(ip).getSession(), isBeaconHttpAllowed(ip));
    })
  );
}

/** `byHand`: the person chose this router in the sign-in window, so it need not be paired yet. */
export async function signInBeacon(ip: string, username: string, password: string, byHand = false): Promise<BeaconAuthState> {
  const clean = ip.trim();
  if (byHand && pairStateOf(clean) !== 'yes') setIpInSet(BEACON_UNPROVEN_KEY, clean, true);
  const c = getBeaconClient(clean);
  try {
    await c.login(username, password);
    const tok = c.getSession();
    const next: BeaconAuthState = {
      ip: clean,
      authenticated: true,
      readOnly: c.isReadOnly(),
      scheme: c.getTransportScheme(),
      username,
      lastError: ''
    };
    saveStoredSession(clean, {
      token: tok,
      readOnly: next.readOnly,
      scheme: next.scheme,
      username
    });
    states.set(clean, next);
    setIpInSet(BEACON_TRUSTED_KEY, clean, true); // credentials worked for this router: confirmed
    remembered.set(clean, { username, password });
    pairingTried.delete(clean);
    await pairSignedIn([clean]); // the person chose this router: from now on it can prove itself
    if (pairStateOf(clean) === 'yes') setIpInSet(BEACON_UNPROVEN_KEY, clean, false);
    publish();
    return next;
  } catch (e) {
    const rawMsg = String(errorText(e, tr('beaconSession.signInFailed', 'Sign-in failed')));
    const isAuthFail = errorCode(e) === 6 || errorCode(e) === -32002 || /PERMISSION_DENIED/i.test(rawMsg);
    const isNoData = errorCode(e) === 5 || /^NO_DATA$/i.test(rawMsg);
    const httpsRequired = Boolean((e as { httpsRequired?: unknown } | null)?.httpsRequired);
    const friendlyErr = httpsRequired
      ? `${clean} has no working HTTPS.`
      : isAuthFail
      ? 'Invalid username or password.'
      : isNoData
        ? 'Beacon proxy returned no data (verify flux-mesh / flux.ap on Gateway).'
        : rawMsg;
    const next: BeaconAuthState = {
      ip: clean,
      authenticated: false,
      readOnly: false,
      scheme: c.getTransportScheme(),
      username,
      lastError: friendlyErr,
      httpsRequired,
      badPassword: isAuthFail
    };
    states.set(clean, next);
    publish();
    throw Object.assign(new Error(friendlyErr), { cause: e });
  }
}

export async function signOutBeacon(ip: string): Promise<void> {
  const clean = ip.trim();
  const c = clients.get(clean);
  remembered.delete(clean);
  saveStoredSession(clean, null);
  autoAuthAttempted.delete(clean);
  if (c) await c.logout().catch(() => {});
  states.delete(clean);
  states.set(clean, { ...getBeaconAuthState(clean), scheme: c?.getTransportScheme() || '' });
  publish();
}

/** An AP's address change was kept: its sign-in, trust and HTTP choice belong to the new address now. */
export function renameBeaconSession(oldIp: string, newIp: string): void {
  const from = oldIp.trim();
  const to = newIp.trim();
  const token = clients.get(from)?.getSession() ?? '';
  const cur = states.get(from);
  if (cur?.authenticated && /^[0-9a-f]{32}$/.test(token)) {
    saveStoredSession(to, { token, readOnly: cur.readOnly, scheme: cur.scheme, username: cur.username });
    states.set(to, { ...cur, ip: to, lastError: '' });
  }
  const login = remembered.get(from);
  remembered.delete(from);
  if (login) remembered.set(to, login);
  setBeaconHttpAllowed(to, isBeaconHttpAllowed(from));
  setIpInSet(BEACON_TRUSTED_KEY, to, isBeaconTrusted(from));
  // Another device may get the old address later: nothing of this AP may stay behind there.
  setBeaconHttpAllowed(from, false);
  forgetBeaconTrust(from);
  saveStoredSession(from, null);
  autoAuthAttempted.delete(from);
  clients.delete(to); // made again from the stored session, for the new address
  clients.delete(from);
  states.delete(from);
  publish();
}

export function invalidateBeaconSession(ip: string): void {
  const clean = ip.trim();
  saveStoredSession(clean, null);
  autoAuthAttempted.delete(clean);
  const c = clients.get(clean);
  c?.setSession('');
  const cur = states.get(clean);
  if (cur) {
    states.set(clean, { ...cur, authenticated: false, lastError: '' });
    publish();
  }
}

export async function signInAllBeacons(
  ips: string[],
  username: string,
  password: string
): Promise<{ succeeded: string[]; failed: { ip: string; error: string }[] }> {
  const unique = [...new Set(ips.map((s) => s.trim()).filter(Boolean))];
  const succeeded: string[] = [];
  const failed: { ip: string; error: string }[] = [];

  await Promise.all(
    unique.map(async (ip) => {
      if (getBeaconAuthState(ip).authenticated) {
        succeeded.push(ip);
        return;
      }
      autoAuthAttempted.add(ip);
      try {
        await signInBeacon(ip, username, password, true);
        succeeded.push(ip);
      } catch (e) {
        failed.push({ ip, error: errorText(e, tr('beaconSession.authenticationFailed', 'Authentication failed')) });
      }
    })
  );
  return { succeeded, failed };
}

/**
 * Re-sign-in to CONFIRMED beacons (isBeaconTrusted): first with the login that worked before in this tab, else
 * with the Gateway's (both in JS memory, never persisted). Unconfirmed nodes are skipped and flagged "sign in needed" instead of
 * receiving the Gateway password (S-10). Attempted IPs are tracked per session so a mismatched
 * password is flagged once without hammering remote RPCs.
 */
export async function autoAuthenticateBeacons(
  ips: string[],
  forceRetry = false
): Promise<{ succeeded: string[]; failed: { ip: string; error: string }[] }> {
  const gateway = getVolatileAuthCreds();

  const unique = [...new Set(ips.map((s) => s.trim()).filter(Boolean))];
  const succeeded: string[] = [];
  const failed: { ip: string; error: string }[] = [];

  await Promise.all(
    unique.map(async (ip) => {
      const cur = getBeaconAuthState(ip);
      if (cur.authenticated) {
        succeeded.push(ip);
        return;
      }
      if (isUnpaired(ip)) return; // only the person may send it a password
      const own = remembered.get(ip);
      if (!own && !gateway) return; // nothing to sign in with (page reloaded)
      if (!isBeaconTrusted(ip)) {
        const msg = t('beacon.confirmNeeded');
        states.set(ip, { ...cur, lastError: msg });
        publish();
        failed.push({ ip, error: msg });
        return;
      }
      if (!forceRetry && autoAuthAttempted.has(ip)) {
        if (cur.lastError) failed.push({ ip, error: cur.lastError });
        return;
      }
      autoAuthAttempted.add(ip);
      try {
        try {
          await signInBeacon(ip, (own ?? gateway!).username, (own ?? gateway!).password); // one exists: checked above
        } catch (err) {
          // Its password was changed: it may follow the Gateway's now.
          if (!own || !getBeaconAuthState(ip).badPassword) throw err;
          remembered.delete(ip);
          if (!gateway || gateway.password === own.password) throw err;
          await signInBeacon(ip, gateway.username, gateway.password);
        }
        succeeded.push(ip);
      } catch (err) {
        const errMsg = String(errorText(err, ''));
        const isAuthErr = /Invalid username or password|PERMISSION_DENIED/i.test(errMsg);
        const msg = isAuthErr ? 'Sign in failed (password differs from Gateway)' : (errMsg || 'Sign in failed');
        states.set(ip, { ...getBeaconAuthState(ip), lastError: msg });
        publish();
        failed.push({ ip, error: msg });
      }
    })
  );
  return { succeeded, failed };
}

export function resetAllBeaconSessions(): void {
  remembered.clear();
  clients.clear();
  try {
    sessionStorage.removeItem(BEACON_ALLOW_HTTP_KEY);
    sessionStorage.removeItem(BEACON_TRUSTED_KEY);
    sessionStorage.removeItem(BEACON_UNPROVEN_KEY);
  } catch { /* ignore */ }
  states.clear();
  forgetPairing();
  pairingTried.clear();
  autoAuthAttempted.clear();
  writeStoredSessions({});
  publish();
}

/** Destroy active beacon sessions on the routers before Gateway logout completes, clearing local state right away (HW-193). */
export async function logoutAllBeaconSessions(): Promise<void> {
  const active = [...clients.values()];
  resetAllBeaconSessions();
  await Promise.allSettled(active.map((c) => c.logout()));
}

registerLogoutHook(logoutAllBeaconSessions);
syncKeepAlive(); // sessions restored after a page reload
