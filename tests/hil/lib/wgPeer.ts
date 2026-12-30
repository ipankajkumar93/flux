// WireGuard peers for a server on the Gateway: links on R2 (the package only, no settings), whose packets reach the
// Gateway from outside through this computer (lib/outside.ts). Only a peer's own address is routed into its tunnel.
import { expect } from '@playwright/test';
import { addPackage, hasPackage } from './packages';
import { AP, GW, sh, shIn, trySh, waitFor } from './router';

export const WG_PKG = 'wireguard-tools';
const TABLE = 180; // + number of the peer

/**
 * wireguard-tools on a router. netifd knows the protocol only after a restart, which the page asks for too; the row
 * that tests that is VPN1.
 */
export async function wgInstall(ip: string, asServer: boolean): Promise<void> {
  if (!hasPackage(ip, WG_PKG)) addPackage(ip, WG_PKG);
  if (!asServer || sh(ip, 'ubus call network get_proto_handlers').includes('"wireguard"')) return;
  sh(ip, '(/etc/init.d/network restart >/dev/null 2>&1 &)');
  await new Promise((r) => setTimeout(r, 12_000));
  expect(
    await waitFor(
      () => (trySh(ip, 'ubus call network get_proto_handlers') ?? '').includes('"wireguard"') && online(ip),
      150_000,
      5000
    ),
    'the network is back with WireGuard'
  ).toBe(true);
}
const online = (ip: string) => trySh(ip, 'ping -c 1 -W 3 1.1.1.1 >/dev/null && echo y') === 'y';

export interface WgConf {
  privateKey: string;
  address: string;
  dns: string;
  serverKey: string;
  psk: string;
  allowed: string;
  endpoint: string;
}
/** The parts of a client configuration, as the page hands it out. */
export function readWgConf(text: string): WgConf {
  const v = (k: string) => new RegExp(`^${k}\\s*=\\s*(.+)$`, 'm').exec(text)?.[1]?.trim() ?? '';
  return {
    privateKey: v('PrivateKey'),
    address: v('Address'),
    dns: v('DNS'),
    serverKey: v('PublicKey'),
    psk: v('PresharedKey'),
    allowed: v('AllowedIPs'),
    endpoint: v('Endpoint')
  };
}

export interface WgPeer {
  dev: string;
  ip: string;
  /** Seconds since the last handshake; -1 = never. */
  handshake(): number;
  ping(target: string): boolean;
  /** An HTTP(S) answer code through the tunnel; '' = nothing. */
  web(url: string): string;
  /** Resolves a name at a DNS server reached through the tunnel. */
  dns(name: string, server: string): boolean;
  drop(): void;
}

/** Brings peer `n` up with the configuration of the page, sent to `endpoint`. */
export function wgPeer(n: number, conf: WgConf, endpoint: string): WgPeer {
  const dev = `hilwg${n}`;
  const ip = conf.address.split(',')[0]!.split('/')[0]!;
  const t = TABLE + n;
  shIn(AP, `umask 077; cat > /tmp/${dev}.key`, conf.privateKey);
  if (conf.psk) shIn(AP, `umask 077; cat > /tmp/${dev}.psk`, conf.psk);
  sh(
    AP,
    `ip link add ${dev} type wireguard && wg set ${dev} private-key /tmp/${dev}.key peer '${conf.serverKey}' ${conf.psk ? `preshared-key /tmp/${dev}.psk ` : ''}endpoint ${endpoint} allowed-ips '${conf.allowed.replace(/\s/g, '')}' persistent-keepalive 5
rm -f /tmp/${dev}.key /tmp/${dev}.psk
ip addr add ${ip}/32 dev ${dev} && ip link set ${dev} mtu 1380 up
ip route add default dev ${dev} src ${ip} table ${t}; ip rule add from ${ip} lookup ${t} prio ${t}`
  );
  return {
    dev,
    ip,
    handshake: () => {
      const at = Number((trySh(AP, `wg show ${dev} latest-handshakes`) ?? '').split(/\s+/)[1] ?? 0);
      return at ? Number(sh(AP, 'date +%s')) - at : -1;
    },
    ping: (target) => trySh(AP, `ping -c 2 -W 3 -I ${ip} ${target} >/dev/null 2>&1 && echo y`) === 'y',
    web: (url) => {
      const code = trySh(AP, `curl -sk -m 8 --interface ${ip} -o /dev/null -w '%{http_code}' '${url}'; true`) ?? '';
      return code === '000' ? '' : code;
    },
    dns: (name, server) => {
      // nslookup cannot be bound to an address: a host route sends just this server into the tunnel.
      const out = trySh(
        AP,
        `ip route add ${server}/32 dev ${dev} src ${ip}; nslookup ${name} ${server} 2>&1 | grep -v ':53' | grep -q 'Address.*[1-9]' && echo y; ip route del ${server}/32 dev ${dev}`
      );
      return out?.trim() === 'y';
    },
    drop: () => dropWgPeers(n)
  };
}

/** Takes away one test peer, or all of them. */
export function dropWgPeers(only = -1): void {
  const list = only < 0 ? '0 1 2 3 4 5 6 7 8 9 10' : String(only);
  trySh(
    AP,
    `for n in ${list}; do ip link del hilwg$n 2>/dev/null; t=$((${TABLE} + n)); while ip rule del prio $t 2>/dev/null; do :; done; ip route flush table $t 2>/dev/null; rm -f /tmp/hilwg$n.key /tmp/hilwg$n.psk; done; true`,
    40_000
  );
}

/** Seconds since the Gateway heard from the peer with this address; -1 = never. */
export function seenByGateway(peerIp: string): number {
  const line = (trySh(GW, 'wg show all dump') ?? '').split('\n').find((l) => l.includes(`${peerIp}/32`));
  const at = Number(line?.split('\t')[5] ?? 0);
  return at ? Number(sh(GW, 'date +%s')) - at : -1;
}
