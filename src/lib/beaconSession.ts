// Per-beacon authenticated UbusClient registry + batch sign-in helper.
// Passwords live strictly in volatile JS memory; only non-secret ephemeral rpcd session tokens
// mirror Gateway's `flux-session` inside tab-scoped `sessionStorage` so F5 reload preserves sessions.
import { writable } from 'svelte/store';
import { createUbusClient, getVolatileAuthCreds, registerLogoutHook, type UbusClient } from './ubus';

export interface BeaconAuthState {
  ip: string;
  authenticated: boolean;
  readOnly: boolean;
  scheme: 'https' | 'http' | '';
  username: string;
  lastError: string;
  /** Last sign-in failed only because the beacon has no working HTTPS and HTTP was not allowed. */
  httpsRequired?: boolean;
}

interface StoredBeaconSession {
  token: string;
  readOnly: boolean;
  scheme: 'https' | 'http' | '';
  username: string;
}

const BEACON_SESSIONS_KEY = 'flux-beacon-sessions';
const BEACON_ALLOW_HTTP_KEY = 'flux-beacon-allow-http';

// ---- Per-beacon "allow unencrypted HTTP" opt-in (tab-scoped, never persisted to flash) ----
function readAllowHttp(): Set<string> {
  try {
    if (typeof sessionStorage === 'undefined') return new Set();
    const raw = JSON.parse(sessionStorage.getItem(BEACON_ALLOW_HTTP_KEY) || '[]');
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    return new Set();
  }
}

export function isBeaconHttpAllowed(ip: string): boolean {
  return readAllowHttp().has(ip.trim());
}

export function setBeaconHttpAllowed(ip: string, allowed: boolean): void {
  const set = readAllowHttp();
  if (allowed) set.add(ip.trim());
  else set.delete(ip.trim());
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (set.size) sessionStorage.setItem(BEACON_ALLOW_HTTP_KEY, JSON.stringify([...set]));
    else sessionStorage.removeItem(BEACON_ALLOW_HTTP_KEY);
  } catch { /* storage unavailable */ }
}
const clients = new Map<string, UbusClient>();
const states = new Map<string, BeaconAuthState>();
const autoAuthAttempted = new Set<string>();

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

export async function signInBeacon(ip: string, username: string, password: string): Promise<BeaconAuthState> {
  const clean = ip.trim();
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
    publish();
    return next;
  } catch (e: any) {
    const rawMsg = String(e?.message || 'Sign-in failed');
    const isAuthFail = e?.code === 6 || e?.code === -32002 || /PERMISSION_DENIED/i.test(rawMsg);
    const isNoData = e?.code === 5 || /^NO_DATA$/i.test(rawMsg);
    const httpsRequired = Boolean(e?.httpsRequired);
    const friendlyErr = httpsRequired
      ? `${clean} has no working HTTPS. Allow an unencrypted (HTTP) sign-in for this router to continue — your password would cross the local network unencrypted.`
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
      httpsRequired
    };
    states.set(clean, next);
    publish();
    throw new Error(friendlyErr);
  }
}

export async function signOutBeacon(ip: string): Promise<void> {
  const clean = ip.trim();
  const c = clients.get(clean);
  saveStoredSession(clean, null);
  autoAuthAttempted.delete(clean);
  if (c) await c.logout().catch(() => {});
  states.set(clean, {
    ip: clean,
    authenticated: false,
    readOnly: false,
    scheme: c?.getTransportScheme() || '',
    username: '',
    lastError: ''
  });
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
        await signInBeacon(ip, username, password);
        succeeded.push(ip);
      } catch (e: any) {
        failed.push({ ip, error: e?.message || 'Authentication failed' });
      }
    })
  );
  return { succeeded, failed };
}

/**
 * Option A Consumer-Mesh Auto-Auth: silently unlock beacons using the Gateway's volatile
 * JS-memory login credentials (never persisted to disk). Tracks attempted IPs per session so
 * mismatched passwords flag `Sign in failed` cleanly once without hammering remote RPCs.
 */
export async function autoAuthenticateBeacons(
  ips: string[],
  forceRetry = false
): Promise<{ succeeded: string[]; failed: { ip: string; error: string }[] }> {
  const creds = getVolatileAuthCreds();
  if (!creds) return { succeeded: [], failed: [] };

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
      if (!forceRetry && autoAuthAttempted.has(ip)) {
        if (cur.lastError) failed.push({ ip, error: cur.lastError });
        return;
      }
      autoAuthAttempted.add(ip);
      try {
        await signInBeacon(ip, creds.username, creds.password);
        succeeded.push(ip);
      } catch (err: any) {
        const errMsg = String(err?.message || '');
        const isAuthErr = /Invalid username or password|PERMISSION_DENIED/i.test(errMsg);
        const msg = isAuthErr ? 'Sign in failed (password differs from Gateway)' : (errMsg || 'Sign in failed');
        const prev = states.get(ip);
        if (prev) {
          states.set(ip, { ...prev, lastError: msg });
          publish();
        }
        failed.push({ ip, error: msg });
      }
    })
  );
  return { succeeded, failed };
}

export function resetAllBeaconSessions(): void {
  clients.clear();
  try { sessionStorage.removeItem(BEACON_ALLOW_HTTP_KEY); } catch { /* ignore */ }
  states.clear();
  autoAuthAttempted.clear();
  writeStoredSessions({});
  publish();
}

registerLogoutHook(resetAllBeaconSessions);
