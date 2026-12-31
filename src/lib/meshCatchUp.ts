// WIFI-13: an access point that did not answer while a Wi-Fi change was sent gets that change when it is back, while
// Flux is open. Only what Flux itself could not deliver; a router that answered and refused is left to the person.
import { get } from 'svelte/store';
import { autoAuthenticateBeacons, getBeaconAuthState, getBeaconClient, invalidateBeaconSession } from './beaconSession';
import { confirmState } from './confirm';
import { POLL_MS, TIMEOUT_MS } from './defaults';
import { errorCode } from './errors';
import { tr } from './i18n';
import {
  checkBeaconRadios,
  clearBeaconOutOfSync,
  forgetMissedSync,
  meshSyncState,
  missedSyncs,
  readGatewayMainWifiProfile,
  syncSingleAdoptedBeacon
} from './meshSync';
import { MeshStatus, callChecked } from './schemas';
import { session } from './stores';
import { toast } from './toast';
import { call } from './ubus';

/** Each send reloads the Wi-Fi of the access point: never again and again. */
const MAX_SENDS = 3;
const sends = new Map<string, number>();

/** The Gateway's Wi-Fi is final: no countdown is running and nothing waits in Unsaved changes. */
async function settled(): Promise<boolean> {
  const c = get(confirmState);
  if (c.active || c.lifecycle === 'applied-pending-confirm') return false;
  const res = await call<{ changes?: Record<string, unknown[]> }>('uci', 'changes', {}, { retries: 0 });
  return !res?.changes?.wireless?.length;
}

const statusOf = (ip: string) =>
  callChecked(
    MeshStatus,
    'flux.mesh',
    'status',
    {},
    { retries: 0, timeoutMs: TIMEOUT_MS.meshStatusConfirm },
    getBeaconClient(ip)
  );

/** Its status once it answers; 'away' = ask again later, 'give-up' = it needs the person (sign-in). */
async function reach(ip: string) {
  if (getBeaconAuthState(ip).authenticated) {
    try {
      return await statusOf(ip);
    } catch (e) {
      if (errorCode(e) !== 6 && errorCode(e) !== -32002) return 'away';
      invalidateBeaconSession(ip); // it restarted, so its sessions are gone
    }
  }
  const { succeeded, failed } = await autoAuthenticateBeacons([ip], true);
  if (!succeeded.length) return failed.length && !getBeaconAuthState(ip).badPassword ? 'away' : 'give-up';
  return statusOf(ip).catch(() => 'away' as const);
}

async function catchUp(ip: string): Promise<void> {
  const st = await reach(ip);
  if (st === 'away') return;
  // Not an Adopted AP of this network any more, or nobody is signed in: the list keeps saying Out of sync.
  if (st === 'give-up' || st.role !== 'agent' || st.mode === 'monitor') return forgetMissedSync(ip);
  const gw = await readGatewayMainWifiProfile();
  if (st.profile_rev && st.profile_rev === gw.profileRev) return clearBeaconOutOfSync(ip); // it had arrived, only the answer was lost
  const n = (sends.get(ip) ?? 0) + 1;
  sends.set(ip, n);
  const name = get(meshSyncState).outOfSyncNames[ip] || ip;
  const res = await syncSingleAdoptedBeacon(ip, gw);
  if (!res.ok) {
    if (n >= MAX_SENDS) forgetMissedSync(ip);
    return;
  }
  sends.delete(ip);
  toast(tr('meshCatchUp.synced', '{name} is back and has the current Wi-Fi settings.', { name }), 'success');
  for (const w of await checkBeaconRadios(ip).catch(() => [])) toast(`${name}: ${w}`, 'error');
}

let running = false;
/** One round over every access point that missed a change. */
export async function catchUpMissedSyncs(): Promise<void> {
  const ips = get(missedSyncs);
  for (const ip of sends.keys()) if (!ips.includes(ip)) sends.delete(ip);
  if (running || !ips.length || get(session).readOnly || get(meshSyncState).syncing) return;
  running = true;
  try {
    for (const ip of ips) if (await settled()) await catchUp(ip);
  } catch {
    /* the Gateway did not answer: the next round asks again */
  } finally {
    running = false;
  }
}

/** While Flux is open and signed in. Returns the stop function. */
export function startCatchUp(): () => void {
  const timer = setInterval(() => {
    if (!document.hidden) void catchUpMissedSyncs();
  }, POLL_MS.missedSync);
  return () => clearInterval(timer);
}
