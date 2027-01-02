// The way to the internet in the kernel, after a connection that carried all traffic is gone. OpenWrt loses it then, and
// Flux puts it back (default-route.uc). A test that repairs it quietly hides that fault: the lab is put right, and it fails.
import { expect } from '@playwright/test';
import { trySh, waitFor } from './router';

const hasRoute = (ip: string) => /^default /m.test(trySh(ip, 'ip -4 route show default') ?? '');

export async function expectLineRoute(ip: string, uplink = 'wwan'): Promise<void> {
  const byItself = await waitFor(() => hasRoute(ip), 15_000, 1000);
  if (!byItself) trySh(ip, `ifup ${uplink}`);
  const online = () => trySh(ip, 'ping -c 1 -W 3 1.1.1.1 >/dev/null && echo y') === 'y';
  expect(await waitFor(online, 60_000), 'online').toBe(true);
  expect(byItself, 'the internet route is there without a restart of the line').toBe(true);
}
