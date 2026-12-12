// "Sign in to <node>" from any screen: try the Gateway's in-memory login first (same password on
// every router is the common case); otherwise open that node's Manage page, which has the form and
// sends the user back to this page afterwards (stores.returnFromSignIn).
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
