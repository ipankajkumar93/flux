// "Sign in to <node>" from any screen: a beacon the admin already confirmed in this tab re-signs in
// with the Gateway's in-memory login; any other node opens its Manage page, whose form asks for its
// password or explicit consent to use the Gateway's (S-10), then returns here (stores.returnFromSignIn).
import { get } from 'svelte/store';
import { autoAuthenticateBeacons, beaconAuthStates } from './beaconSession';
import { openManageForSignIn } from './stores';

/** Resolves true when the node is now signed in; false when the user was sent to sign in on Manage. */
export async function signInNodeOrOpenManage(ip: string): Promise<boolean> {
  await autoAuthenticateBeacons([ip]).catch(() => {});
  if (get(beaconAuthStates)[ip]?.authenticated) return true;
  openManageForSignIn(ip);
  return false;
}
