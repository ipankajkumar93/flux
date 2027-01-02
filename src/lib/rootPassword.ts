// HW-85: a router without a root password lets everybody on the network in as root, and Flux must say so.
// A sign-in that worked proves nothing: without a password rpcd accepts any (VERIFIED on 25.12.7), so an empty one is tried.
import { get, writable } from 'svelte/store';
import { MOCK_ENABLED } from './mockUbus';
import { createUbusClient, defaultUbusClient, registerLogoutHook, type UbusClient } from './ubus';

/** The Config Health finding that opens the page where a password is set. */
export const NO_ROOT_PASSWORD = 'no-root-password';

/** This router has no root password: the notice above every page and the bell. False while unknown. */
export const rootPasswordMissing = writable(false);
/** The same for the access points of this router (address -> name), for the bell. */
export const apsWithoutPassword = writable<Record<string, string>>({});
registerLogoutHook(() => {
  rootPasswordMissing.set(false);
  apsWithoutPassword.set({});
});

/** Demo only (?nopw): the routers that got a password since. */
const demoSet = new Set<string>();

/** True when the router has no root password, null when it could not be asked. Leaves every session alone. */
export async function hasNoRootPassword(
  client: Pick<UbusClient, 'checkPassword'> & { targetIp?: string } = defaultUbusClient
): Promise<boolean | null> {
  if (MOCK_ENABLED)
    return typeof location !== 'undefined' && /[?&]nopw\b/.test(location.search) && !demoSet.has(client.targetIp ?? '');
  return client.checkPassword('root', '').catch(() => null);
}

/** Asks this router (and optionally access points known to have none) again. An unanswered question keeps what is shown. */
export async function refreshRootPassword(includeAps = true): Promise<void> {
  const aps = includeAps ? Object.keys(get(apsWithoutPassword)) : [];
  await Promise.all([
    hasNoRootPassword().then((missing) => {
      if (missing !== null) rootPasswordMissing.set(missing);
    }),
    ...aps.map(async (ip) => {
      if ((await hasNoRootPassword(createUbusClient({ targetIp: ip }))) === false) forgetAp(ip);
    })
  ]);
}

function forgetAp(ip: string): void {
  apsWithoutPassword.update((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== ip)));
}

/** Flux has just set a password on this router ('') or on an access point. */
export function rootPasswordSet(targetIp = ''): void {
  if (MOCK_ENABLED) demoSet.add(targetIp);
  if (targetIp) forgetAp(targetIp);
  else rootPasswordMissing.set(false);
}

/** Result of a Config Health scan. A router that did not answer keeps its state, one that left is dropped. */
export function noteRootPasswords(
  routers: readonly { ip: string; name: string; noRootPassword?: boolean }[],
  localIp: string
): void {
  const local = routers.find((r) => r.ip === localIp)?.noRootPassword;
  if (local !== undefined) rootPasswordMissing.set(local);
  apsWithoutPassword.update((before) =>
    Object.fromEntries(
      routers.filter((r) => r.ip !== localIp && (r.noRootPassword ?? r.ip in before)).map((r) => [r.ip, r.name])
    )
  );
}
