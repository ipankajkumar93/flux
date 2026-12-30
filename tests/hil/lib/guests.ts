// Several Wi-Fi clients at once on the probe router, to see whether one client reaches another. All of them live on one
// router without network namespaces, where a ping between two own addresses never leaves the box. So the packets go to
// an address nobody has, with the other client's MAC as the neighbour, and the other client's received bytes are
// counted. TTL 1: the receiving router does not send them on.
import { sh, trySh } from './router';
import { q } from './wifiClient';

export interface Client {
  dev: string;
  mac: string;
}
const NAME = (n: number) => `hilg${n}`;
const COUNT = 10;
const SIZE = 1000;
/** Bytes that must have arrived to call it reachable, and that noise stays below. */
export const REACHED = (COUNT * SIZE) / 2;

/** Joins client `n` and leaves it joined. `host` is its last address number in the network `net` (a.b.c). */
export function joinClient(
  ip: string,
  n: number,
  phy: string,
  bssid: string,
  ssid: string,
  key: string,
  net: string
): Client {
  const dev = NAME(n);
  const mac = `02:00:5e:33:44:0${n}`;
  const conf = `network={\n  ssid=${JSON.stringify(ssid)}\n  scan_ssid=1\n  bssid=${bssid}\n  key_mgmt=WPA-PSK\n  psk=${JSON.stringify(key)}\n  ieee80211w=1\n}\n`;
  const out = sh(
    ip,
    `iw phy ${phy} interface add ${dev} type managed && ip link set ${dev} address ${mac} && ip link set ${dev} up || { echo "ERR add"; exit 0; }
printf '%s' ${q(conf)} > /tmp/${dev}.conf
wpa_supplicant -B -P /var/run/${dev}.pid -i ${dev} -c /tmp/${dev}.conf >/dev/null 2>&1
i=0; while [ $i -lt 40 ]; do iw dev ${dev} station dump | grep -q 'authorized:[[:space:]]*yes' && break; sleep 1; i=$((i+1)); done
sleep 2; iw dev ${dev} station dump | grep -q 'authorized:[[:space:]]*yes' && echo JOINED
ip addr add ${net}.${240 + n}/32 dev ${dev}; ip route add ${net}.0/24 dev ${dev} metric ${900 + n}; iw dev ${dev} link`,
    90_000
  );
  if (!out.includes('JOINED')) throw new Error(`client ${dev} did not join ${bssid}: ${out.slice(-300)}`);
  return { dev, mac };
}

/** A fixed neighbour entry. Through ucode: the `ip neigh` of busybox can only show them. */
export function neighbour(ip: string, what: 'NEWNEIGH' | 'DELNEIGH', row: Record<string, string>): void {
  const flags = what === 'NEWNEIGH' ? 'c.NLM_F_CREATE | c.NLM_F_REPLACE' : '0';
  const code = `import * as rtnl from "rtnl"; const c = rtnl.const;
let m = ${JSON.stringify(row)}; m.family = c.AF_INET; m.state = c.NUD_PERMANENT;
rtnl.request(c.RTM_${what}, ${flags}, m); if (rtnl.error()) { print("ERR ", rtnl.error(), "\\n"); }`;
  const out = sh(ip, `printf '%s' ${q(code)} > /tmp/hil-neigh.uc; ucode /tmp/hil-neigh.uc; rm -f /tmp/hil-neigh.uc`);
  if (out.includes('ERR')) throw new Error(`neighbour ${what} on ${ip}: ${out}`);
}

/** Bytes that `to` received while `COUNT` packets of `SIZE` bytes were sent to its MAC from `fromDev` on router `ip`. */
export function bytesArriving(ip: string, fromDev: string, to: Client, at: string, net: string): number {
  const rx = () => Number(sh(at, `cat /sys/class/net/${to.dev}/statistics/rx_bytes`));
  const target = `${net}.77`;
  const row = { dev: fromDev, dst: target };
  neighbour(ip, 'NEWNEIGH', { ...row, lladdr: to.mac });
  try {
    const before = rx();
    sh(ip, `ping -I ${fromDev} -t 1 -c ${COUNT} -s ${SIZE} -W 1 ${target} >/dev/null 2>&1; sleep 1; true`, 60_000);
    return rx() - before;
  } finally {
    neighbour(ip, 'DELNEIGH', row);
  }
}

export function dropClients(ip: string): void {
  trySh(
    ip,
    `for i in 0 1 2; do d=hilg$i; kill $(cat /var/run/$d.pid 2>/dev/null) 2>/dev/null; iw dev $d del 2>/dev/null; rm -f /tmp/$d.conf /var/run/$d.pid; done; true`
  );
}
