// The name of this computer is the owner's, no test may change it. A computer without a fixed name takes the one the
// network gives it: from 2026-12-23 to 2026-12-31 it was called hil-dv3-lap, hil-same and hilbox after test names, and
// dnsmasq keeps such a name in its lease long after the settings are back.
// playwright.hil.config.ts runs the default export before every hardware run, and what it returns after the run.
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { onLan } from './laptop';
import { GW, sh, trySh, waitFor } from './router';

/** run.sh stops the round at an error with these words. */
export const NAME_ERROR = 'COMPUTER NAME';

/** What /etc/hostname sets for good; '' = nothing, then the network decides (as NetworkManager sees it). */
export function fixedName(etcHostname: string): string {
  const name = etcHostname.replace(/^\s*#.*$/gm, '').trim();
  return /^localhost(\.|$)/.test(name) ? '' : name;
}

/** The name in the lease of a device: '' without a lease, '*' when the lease has no name. */
export function leaseName(leases: string, mac: string): string {
  const line = leases.split('\n').find((l) => l.split(' ')[1]?.toLowerCase() === mac.toLowerCase());
  return line?.split(' ')[3] ?? '';
}

/** Is this lease name a leftover: neither empty nor the computer's own name? */
export const isLeftover = (lease: string, own: string): boolean =>
  !['', '*', own.split('.')[0]!.toLowerCase()].includes(lease.toLowerCase());

/**
 * Takes the name out of a lease; the address and its time stay. dnsmasq reads the file only when it starts and writes
 * its own copy over it, so it has to be stopped meanwhile (about 2 s without DNS and DHCP).
 */
export async function clearLeaseName(host: string, mac: string): Promise<void> {
  if (!/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(mac)) throw new Error(`bad MAC ${mac}`);
  sh(
    host,
    `trap '' HUP; /etc/init.d/dnsmasq stop; n=0; while pidof dnsmasq >/dev/null && [ $n -lt 10 ]; do sleep 1; n=$((n+1)); done
awk 'tolower($2) == "${mac.toLowerCase()}" { $4 = "*" } 1' /tmp/dhcp.leases > /tmp/hil.leases && [ -s /tmp/hil.leases ] && cat /tmp/hil.leases > /tmp/dhcp.leases
rm -f /tmp/hil.leases; /etc/init.d/dnsmasq start`
  );
  if (!(await waitFor(() => trySh(host, 'pidof dnsmasq >/dev/null && echo up') === 'up', 20_000)))
    throw new Error(`${host}: dnsmasq does not run after the lease name was cleared`);
}

/** Clears a name a test left in this computer's lease on the Gateway. Returns that name, '' when there was none. */
export async function clearOwnLeftover(own: string): Promise<string> {
  let mac: string;
  try {
    mac = onLan().mac;
  } catch {
    return ''; // not on the LAN now: no lease of ours to look after
  }
  const leases = trySh(GW, 'cat /tmp/dhcp.leases');
  if (leases === null) {
    console.log(`computer name: ${GW} does not answer, its lease was not checked`);
    return '';
  }
  const name = leaseName(leases, mac);
  // A name saved on the router for this computer is a setting, not a leftover.
  const saved = (trySh(GW, 'uci -q show dhcp') ?? '').toLowerCase().includes(mac.toLowerCase());
  if (saved || !isLeftover(name, own)) return '';
  await clearLeaseName(GW, mac);
  const now = leaseName(sh(GW, 'cat /tmp/dhcp.leases'), mac);
  if (isLeftover(now, own)) throw new Error(`${NAME_ERROR}: the lease on ${GW} still says "${now}"`);
  return name;
}

export default async function keepLaptopName(): Promise<() => Promise<void>> {
  let etc = '';
  try {
    etc = readFileSync('/etc/hostname', 'utf8');
  } catch {
    // no such file: no fixed name
  }
  const own = fixedName(etc);
  if (!own)
    throw new Error(
      `${NAME_ERROR}: this computer has no fixed name, so a test could rename it. Set one first: hostnamectl set-hostname <name>`
    );
  const before = hostname();
  return async () => {
    const left = await clearOwnLeftover(own);
    if (left) console.log(`computer name: "${left}" taken out of the lease on ${GW}`);
    if (hostname() !== before)
      throw new Error(`${NAME_ERROR}: a test changed the name of this computer from "${before}" to "${hostname()}"`);
  };
}
