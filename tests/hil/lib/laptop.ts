// What this computer notices: it is a device on the LAN (cable) and, over its own Wi-Fi in front of the Gateway, also a
// client from outside.
import { execFileSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { GW } from './router';

/** Runs a program; '' when it fails or takes too long. */
export function run(cmd: string, args: string[], timeoutMs = 15_000): string {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return '';
  }
}

export type Answer = 'address' | 'blocked' | 'silent';

/** Asks `server` for a name. A name that is blocked still gets a reply; no reply at all is `silent`. */
export function askDns(name: string, server = GW): Answer {
  const out = run('dig', ['+time=3', '+tries=1', `@${server}`, name, 'A']);
  if (!/status: \w+/.test(out)) return 'silent';
  const found = [...out.matchAll(/\sIN\s+A\s+([0-9.]+)/g)].map((m) => m[1]!);
  return found.some((a) => a !== '0.0.0.0') ? 'address' : 'blocked';
}

interface Here {
  name: string;
  address: string;
  mac: string;
}
function interfaces(): Here[] {
  return Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? [])
      .filter((a) => a.family === 'IPv4' && !a.internal)
      .map((a) => ({ name, address: a.address, mac: a.mac }))
  );
}
const lanNet = GW.split('.').slice(0, 3).join('.') + '.';

/** This computer on the LAN of the Gateway. */
export function onLan(): Here {
  const me = interfaces().find((i) => i.address.startsWith(lanNet));
  if (!me) throw new Error('this computer is not on the LAN');
  return me;
}
/** This computer on the network in front of the Gateway (its uplink network). */
export function outside(): Here {
  const me = interfaces().find((i) => !i.address.startsWith(lanNet) && /^(wl|en|eth)/.test(i.name));
  if (!me) throw new Error('this computer has no address in front of the Gateway');
  return me;
}
