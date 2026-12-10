// In-memory per-beacon authenticated UbusClient registry + batch sign-in helper.
// Session tokens live strictly in memory for the current browser tab and are never persisted.
import { writable } from 'svelte/store';
import { createUbusClient, getVolatileAuthCreds, registerLogoutHook, type UbusClient } from './ubus';

export interface BeaconAuthState {
  ip: string;
  authenticated: boolean;
  readOnly: boolean;
  scheme: 'https' | 'http' | '';
  username: string;
  lastError: string;
}

const clients = new Map<string, UbusClient>();
const states = new Map<string, BeaconAuthState>();
const autoAuthAttempted = new Set<string>();

export const beaconAuthStates = writable<Record<string, BeaconAuthState>>({});

function publish() {
  const snap: Record<string, BeaconAuthState> = {};
  for (const [k, v] of states.entries()) snap[k] = { ...v };
  beaconAuthStates.set(snap);
}

export function getBeaconClient(ip: string): UbusClient {
  const clean = ip.trim();
  let c = clients.get(clean);
  if (!c) {
    c = createUbusClient({
      targetIp: clean,
      onSessionExpired: (expiredIp) => {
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
    const next: BeaconAuthState = {
      ip: clean,
      authenticated: true,
      readOnly: c.isReadOnly(),
      scheme: c.getTransportScheme(),
      username,
      lastError: ''
    };
    states.set(clean, next);
    publish();
    return next;
  } catch (e: any) {
    const next: BeaconAuthState = {
      ip: clean,
      authenticated: false,
      readOnly: false,
      scheme: c.getTransportScheme(),
      username,
      lastError: e?.message || 'Sign-in failed'
    };
    states.set(clean, next);
    publish();
    throw e;
  }
}

export async function signOutBeacon(ip: string): Promise<void> {
  const clean = ip.trim();
  const c = clients.get(clean);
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
      } catch {
        const msg = 'Sign in failed (password differs from Gateway)';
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
  states.clear();
  autoAuthAttempted.clear();
  publish();
}

registerLogoutHook(resetAllBeaconSessions);
