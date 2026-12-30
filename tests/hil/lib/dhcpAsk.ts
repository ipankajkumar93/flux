// What a device on a wire gets from DHCP: BusyBox udhcpc on R2's side of the cable, with a script that only writes the
// answer down. Nothing is configured on R2. The lease is given back at once, unless `keep` is set.
import { AP, sh, trySh } from './router';

export interface Offer {
  ip: string;
  router: string;
  dns: string;
  leaseSec: number;
  server: string;
  domain: string;
}
interface Ask {
  /** Device on R2 the question goes out on. */
  dev?: string;
  /** The router that asks. */
  via?: string;
  /** Host name the device sends. */
  name?: string;
  /** Leave the lease on the server. */
  keep?: boolean;
}

/** null = nobody answered. */
export function askDhcp({ dev = 'br-lan', via = AP, name = '', keep = false }: Ask = {}): Offer | null {
  if (!/^[\w.@-]+$/.test(dev) || !/^[a-z0-9-]*$/.test(name)) throw new Error(`askDhcp: ${dev} ${name}`);
  const out = sh(
    via,
    `rm -f /tmp/hil-ask.out
cat > /tmp/hil-ask.sh <<'EOF'
#!/bin/sh
[ "$1" = bound ] && printf '%s\\n' "$ip|$router|$dns|$lease|$serverid|$domain" > /tmp/hil-ask.out
exit 0
EOF
chmod +x /tmp/hil-ask.sh
udhcpc -f -q -n ${keep ? '' : '-R'} -t 4 -T 3 -i ${dev} ${name ? `-x hostname:${name}` : ''} -s /tmp/hil-ask.sh >/dev/null 2>&1
cat /tmp/hil-ask.out 2>/dev/null; rm -f /tmp/hil-ask.sh /tmp/hil-ask.out; true`,
    40_000
  ).trim();
  if (!out) return null;
  const [ip = '', router = '', dns = '', lease = '', server = '', domain = ''] = out.split('|');
  return { ip, router, dns, leaseSec: Number(lease), server, domain };
}

/** Every DHCP server that offers an address on this network within a few seconds, by asking several times. */
export function dhcpServers(rounds = 6, dev = 'br-lan', via = AP): string[] {
  const seen = new Set<string>();
  for (let i = 0; i < rounds; i++) {
    const o = askDhcp({ dev, via });
    if (o) seen.add(o.server);
  }
  return [...seen].sort();
}

/** The MAC the questions of askDhcp carry. */
export const askerMac = (dev = 'br-lan', via = AP) =>
  (trySh(via, `cat /sys/class/net/${dev}/address`) ?? '').trim().toLowerCase();
