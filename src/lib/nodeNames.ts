// Single source of truth for router (Gateway / Beacon) display names.
//
// Every screen used to keep its own copy of a router's name, so a rename showed up only where the
// next refetch happened. Now: whoever learns a router's live hostname (a save on this router, a save
// on a Beacon via Manage, the mesh node poll, the fleet snapshot) calls noteNodeName(), and every
// screen renders names through `$nodeNameOf(ip, fallback)`, so all of them update together.
import { derived, get, writable } from 'svelte/store';
import { registerLogoutHook } from './ubus';

/** ip -> live hostname. */
export const nodeNames = writable<Record<string, string>>({});

let selfIp = '';

const clean = (name: unknown): string => String(name ?? '').trim();
const isIp = (ip: unknown): ip is string => typeof ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip.trim());

/** Record a router's live hostname (no-op when unchanged, so polls do not cause re-renders). */
export function noteNodeName(ip: unknown, name: unknown): void {
  const n = clean(name);
  if (!isIp(ip) || !n) return;
  const key = ip.trim();
  if (get(nodeNames)[key] === n) return;
  nodeNames.update((m) => ({ ...m, [key]: n }));
}

/** Record several routers at once (e.g. a mesh `nodes` reply). */
export function noteNodeNames(list: { ip?: unknown; name?: unknown }[] | null | undefined): void {
  for (const r of list ?? []) noteNodeName(r?.ip, r?.name);
}

/** The LAN IP of the router this UI is signed in to (learned from the fleet snapshot). */
export function noteSelfIp(ip: unknown): void {
  if (isIp(ip)) selfIp = ip.trim();
}

/** This router's own hostname changed (Administration save). */
export function noteSelfName(name: unknown): void {
  if (selfIp) noteNodeName(selfIp, name);
}

/** `$nodeNameOf(ip, fallback)`: the live name for `ip`, else the caller's fallback. */
export const nodeNameOf = derived(nodeNames, (m) => (ip: string | undefined | null, fallback = ''): string =>
  (ip && m[ip.trim()]) || fallback
);

registerLogoutHook(() => {
  nodeNames.set({});
  selfIp = '';
});
