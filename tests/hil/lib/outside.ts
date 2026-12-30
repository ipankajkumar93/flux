// A client in front of the Gateway and a server behind it, for forwards, DMZ, UPnP and VPN: what is really open from
// outside. The client is this computer over its own Wi-Fi, which is on the network of the Gateway's uplink. The server
// must be on another machine (this computer would drop packets from its own address), so it lives on R2: a free LAN
// address on which every TCP port shows a page with a mark. Runtime only, stop() takes everything away.
import { spawn, type ChildProcess } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { onLan, outside, run } from './laptop';
import { uplinkOf } from './dut';
import { AP, GW, sh, shIn, trySh } from './router';

const WEB = 18080;
const TABLE = 'hil_server';

export const wanIp = (): string => {
  const ip = uplinkOf(GW).address;
  if (!ip) throw new Error('the Gateway has no uplink address');
  return ip;
};

/** What a client from outside gets on this TCP port of the Gateway; '' = nothing answers. */
export const askOutside = (port: number, sec = 5): string =>
  run('curl', ['-s', '-m', String(sec), '--interface', outside().name, `http://${wanIp()}:${port}/`], (sec + 5) * 1000);

/** Does a TCP connection from outside come about at all (whatever answers)? */
export const tcpOpen = (port: number): boolean =>
  run('python3', [
    '-c',
    'import socket,sys\nsocket.create_connection((sys.argv[1],int(sys.argv[2])),3,(sys.argv[3],0)).close()\nprint("open")',
    wanIp(),
    String(port),
    outside().address
  ]) === 'open';

/** The same page asked from the LAN side by R2, from its own address. */
export const askFromLan = (host: string, port: number, sec = 5): string =>
  trySh(AP, `curl -s -m ${sec} http://${host}:${port}/`, (sec + 10) * 1000) ?? '';

/** Sends a few UDP packets from outside to a port of the Gateway. */
export async function udpFromOutside(port: number): Promise<void> {
  const from = outside().address;
  const to = wanIp();
  const s = createSocket('udp4');
  await new Promise<void>((done, fail) => {
    s.once('error', fail);
    s.bind(0, from, done);
  });
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((done, fail) => s.send('hil', port, to, (e) => (e ? fail(e) : done())));
    await new Promise((r) => setTimeout(r, 200));
  }
  s.close();
}

/** An address of the LAN that nobody has: not in the pool, no lease, no reservation, no neighbour, no answer. */
export function freeLanIp(not: string[] = []): string {
  const net = GW.replace(/\d+$/, '');
  const known = sh(
    GW,
    'cat /tmp/dhcp.leases; uci show dhcp; uci show firewall; uci show network; ip -4 neigh show; true'
  );
  const start = Number(trySh(GW, 'uci -q get dhcp.lan.start') || 100);
  const last = start + Number(trySh(GW, 'uci -q get dhcp.lan.limit') || 150) - 1;
  for (let n = 253; n > 1; n--) {
    const ip = `${net}${n}`;
    if (n >= start && n <= last) continue;
    if (not.includes(ip) || new RegExp(`${ip.replace(/\./g, '\\.')}(?!\\d)`).test(known)) continue;
    if (trySh(GW, `ping -c 1 -W 1 ${ip} >/dev/null 2>&1 && echo y`) !== 'y') return ip;
  }
  throw new Error('no free address on the LAN');
}

export interface LanServer {
  ip: string;
  /** What its page says, so an answer cannot come from another device. */
  mark: string;
  mac: string;
  /** Destination ports of new connections that arrived at this address since `forget()`. */
  seen(proto: 'tcp' | 'udp'): number[];
  forget(): void;
}

let count = 0;
/**
 * Starts a server at a free LAN address (or `at`). Several may run at once. The address is on R2's loopback with a
 * neighbour entry on the Gateway: on the bridge R2 would announce it, and Flux would take it for an access point.
 * `device`: `at` already belongs to a test device on R2 (lib/lanDevice.ts), only the server is added.
 */
export function lanServer(at = '', device = false): LanServer {
  const ip = at || freeLanIp();
  if (!ip.startsWith(GW.replace(/\d+$/, ''))) throw new Error(`${ip} is not in the LAN`);
  const n = ++count;
  const mark = `hil-server-${n}-${Date.now().toString(36)}`;
  const dir = `/tmp/hilweb${n}`;
  const mac = device ? sh(AP, 'cat /sys/class/net/hilsta/address') : sh(AP, 'cat /sys/class/net/br-lan/address');
  if (device) sh(AP, 'nft delete table inet hil_device 2>/dev/null; true');
  else {
    sh(AP, `ip addr add ${ip}/32 dev lo`);
    sh(GW, `ip neigh replace ${ip} lladdr ${mac} dev br-lan nud permanent`);
  }
  sh(
    AP,
    `mkdir -p ${dir} && echo '${mark}' > ${dir}/index.html
ip route replace ${outside().address}/32 via ${GW} dev br-lan
(uhttpd -f -p ${ip}:${WEB} -h ${dir} >/dev/null 2>&1 & echo $! > ${dir}.pid)`
  );
  // Every other TCP port of the address leads to the page too, and the ports asked for are written down.
  shIn(
    AP,
    'nft -f -',
    `table inet ${TABLE}${n} {
  set tcpseen { type inet_service; flags dynamic; size 2048; }
  set udpseen { type inet_service; flags dynamic; size 2048; }
  chain see { type filter hook prerouting priority -300; ip daddr ${ip} tcp flags & (syn|ack) == syn add @tcpseen { tcp dport }; ip daddr ${ip} udp dport 1-65535 add @udpseen { udp dport }; }
  chain nat { type nat hook prerouting priority -110; ip daddr ${ip} tcp dport != ${WEB} dnat ip to ${ip}:${WEB}; }
}
`
  );
  const answer = sh(
    GW,
    `for i in 1 2 3 4 5; do curl -s -m 4 http://${ip}:${WEB}/ && break; sleep 1; done; true`,
    60_000
  );
  if (answer !== mark) {
    stopLanServers();
    throw new Error(`the test server at ${ip} does not answer the Gateway ("${answer}")`);
  }
  return {
    ip,
    mark,
    mac,
    seen: (proto) => {
      const set = sh(AP, `nft list set inet ${TABLE}${n} ${proto}seen`);
      const names = /elements = \{([\s\S]*?)\}/.exec(set)?.[1] ?? '';
      return names.split(',').flatMap((p) => (/^\s*\d+/.test(p) ? [Number(p.trim().split(' ')[0])] : []));
    },
    forget: () => void sh(AP, `nft flush set inet ${TABLE}${n} tcpseen; nft flush set inet ${TABLE}${n} udpseen`)
  };
}

/** Takes away every test server, also those of an earlier run. */
export function stopLanServers(): void {
  trySh(
    AP,
    `for p in /tmp/hilweb*.pid; do [ -e "$p" ] && kill $(cat "$p") 2>/dev/null; done
for t in $(nft list tables inet | sed -n 's/^table inet \\(${TABLE}[0-9]*\\)$/\\1/p'); do
  a=$(nft list chain inet $t see | sed -n 's/.*ip daddr \\([0-9.]*\\) tcp flags.*/\\1/p' | head -1)
  [ -n "$a" ] && ip addr del "$a/32" dev lo 2>/dev/null
  nft delete table inet $t
done
ip route del ${outside().address}/32 via ${GW} dev br-lan 2>/dev/null
rm -rf /tmp/hilweb*; true`,
    40_000
  );
  // A permanent entry on br-lan is always one of a test server.
  trySh(GW, 'ip -4 neigh flush dev br-lan nud permanent; true');
}

/**
 * Lets this computer use the internet through the Gateway: a socket bound to its cable takes every address for a
 * neighbour, and the Gateway answers for the ones it routes elsewhere. Only in the router's memory.
 */
const PROXY = '/proc/sys/net/ipv4/conf/br-lan/proxy_arp';
export const laptopBehindGateway = (on: boolean): void => void sh(GW, `echo ${on ? 1 : 0} > ${PROXY}`);

/** Can this computer open a web page through the Gateway now? Needs laptopBehindGateway(true). */
export function laptopOnline(url = 'http://1.1.1.1/'): boolean {
  const args = ['-s', '-m', '6', '-o', '/dev/null', '-w', '%{http_code}', '--interface', onLan().name, url];
  return !['', '000'].includes(run('curl', args));
}

export interface Relay {
  /** Where a machine on the LAN sends its packets so that they reach the Gateway from outside. */
  endpoint: string;
  stop(): void;
}
/** Passes UDP from the LAN to a port of the Gateway's outside address, through this computer's own Wi-Fi. */
export async function relayFromOutside(toPort: number, localPort = 18500 + (toPort % 400)): Promise<Relay> {
  const lan = onLan().address;
  const child: ChildProcess = spawn(
    'socat',
    [`UDP4-LISTEN:${localPort},bind=${lan},fork,reuseaddr`, `UDP4:${wanIp()}:${toPort},bind=${outside().address}`],
    { stdio: 'ignore', detached: true }
  );
  await new Promise((r) => setTimeout(r, 700));
  if (child.exitCode !== null) throw new Error('the UDP relay did not start');
  const stop = () => {
    // The whole group: a child runs per sender.
    if (child.pid) run('kill', ['--', `-${child.pid}`]);
  };
  relays.push(stop);
  return { endpoint: `${lan}:${localPort}`, stop };
}
const relays: (() => void)[] = [];
export const stopRelays = (): void => relays.splice(0).forEach((stop) => stop());
