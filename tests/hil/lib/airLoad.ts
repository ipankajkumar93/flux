// A busy 2.4 GHz channel: `from` sends as fast as it can over its own Wi-Fi to a client on the radio of `to`, so `to`
// measures the channel as taken by others. Runtime only.
import { expect } from '@playwright/test';
import { apBssidOf } from './dut';
import { dropClients, joinClient, neighbour } from './guests';
import { sh, trySh, uciGet } from './router';

const NET = '192.168.1';
const IP = `${NET}.241`; // the address joinClient gives client 1
const PORT = 18081;

/** Takes a fixed neighbour entry away again, if it is there. */
export function dropNeighbour(ip: string, dst: string, dev = 'br-lan'): void {
  if (sh(ip, `ip neigh show | grep -c '^${dst.replace(/\./g, '[.]')} dev ${dev} .*PERMANENT'; true`) !== '0')
    neighbour(ip, 'DELNEIGH', { dev, dst });
}

export function stopAirLoad(from: string, to: string): void {
  trySh(
    to,
    `[ -e /tmp/hilload.pid ] && kill $(cat /tmp/hilload.pid) 2>/dev/null; rm -f /tmp/hilload.pid; while ip rule del prio 178 2>/dev/null; do :; done; ip route flush table 178 2>/dev/null; true`
  );
  dropClients(to);
  trySh(
    from,
    `[ -e /tmp/hilweb.pid ] && kill $(cat /tmp/hilweb.pid) 2>/dev/null; rm -rf /tmp/hilweb /tmp/hilweb.pid; true`
  );
  dropNeighbour(from, IP);
}

/** Starts it and returns the Mbit/s that arrive. */
export function startAirLoad(from: string, to: string): number {
  for (const ip of [from, to])
    expect(sh(ip, `grep -c ' ${IP} ' /tmp/dhcp.leases 2>/dev/null; true`) || '0', `${IP} is free`).toBe('0');
  const ssid = uciGet(from, 'wireless.default_radio0.ssid');
  const c = joinClient(to, 1, 'phy0', apBssidOf(from, ssid), ssid, uciGet(from, 'wireless.default_radio0.key'), NET);
  neighbour(from, 'NEWNEIGH', { dev: 'br-lan', dst: IP, lladdr: c.mac });
  sh(
    from,
    `mkdir -p /tmp/hilweb && dd if=/dev/null of=/tmp/hilweb/zero bs=1M seek=1900 count=0 2>/dev/null
(uhttpd -f -p ${from}:${PORT} -h /tmp/hilweb >/dev/null 2>&1 & echo $! > /tmp/hilweb.pid); sleep 1`
  );
  sh(
    to,
    `ip rule add from ${IP} lookup 178 prio 178 && ip route add ${from}/32 dev ${c.dev} src ${IP} table 178
(curl -s -o /dev/null --interface ${IP} http://${from}:${PORT}/zero >/dev/null 2>&1 & echo $! > /tmp/hilload.pid)`
  );
  const f = `/sys/class/net/${c.dev}/statistics/rx_bytes`;
  const mbit = Number(sh(to, `sleep 3; a=$(cat ${f}); sleep 5; b=$(cat ${f}); echo $(( (b - a) * 8 / 5000000 ))`));
  expect(mbit, 'the test traffic runs over the Wi-Fi').toBeGreaterThan(20);
  return mbit;
}
