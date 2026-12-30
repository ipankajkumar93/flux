// A device with an address, on the Wi-Fi of the other router: one radio of router `on` joins, asks for an address, and
// only that address uses the new way. Runtime only; leave() takes everything away.
// `behind`: the device's own router (`on`) is also the one that gives the address, behind a bridge. Its packets then go
// out of the radio, through the bridge, and enter `on` again from the LAN, as those of a separate device would.
import { neighbour } from './guests';
import { sh, trySh, waitFor } from './router';
import { cleanupProbe, probeWifiHeld, releaseProbe } from './wifiClient';

const IF = 'hilsta';
const LAN = '/proc/sys/net/ipv4/conf/br-lan';

export interface Station {
  mac: string;
  ip: string;
  /** Runs a command on the device's router; $L is the device's address (e.g. curl --interface $L). */
  sh(cmd: string, timeoutMs?: number): string;
  online(): boolean;
  leave(): Promise<void>;
}

export async function station(o: {
  on: string;
  phy?: 'phy0' | 'phy1';
  ssid: string;
  key: string | null;
  bssid?: string;
  /** The router whose lease list names the device, and its address in that network. */
  leaseFrom: string;
  gateway: string;
  behind?: boolean;
  mac?: string;
  holdSec?: number;
}): Promise<Station> {
  const mac = o.mac ?? '02:00:5e:44:55:77';
  const held = probeWifiHeld(o.on, o.phy ?? 'phy0', o.ssid, o.key, o.holdSec ?? 900, mac, o.bssid ?? '').then(
    (p) => p.detail,
    (e: Error) => e.message
  );
  const clean = () =>
    trySh(
      o.on,
      `nft delete table inet hil_station 2>/dev/null; while ip rule del prio 177 2>/dev/null; do :; done; ip route flush table 177 2>/dev/null; for f in arp_ignore accept_local; do [ -e /tmp/hil.$f ] && cat /tmp/hil.$f > ${LAN}/$f; rm -f /tmp/hil.$f; done; true`
    );
  const leave = async () => {
    clean();
    releaseProbe(o.on);
    await held;
    cleanupProbe(o.on);
    trySh(o.on, 'rm -f /tmp/hilsta.stop');
    trySh(
      o.leaseFrom,
      `awk '$2 != "${mac}"' /tmp/dhcp.leases > /tmp/hil.leases && cat /tmp/hil.leases > /tmp/dhcp.leases; rm -f /tmp/hil.leases`
    );
  };
  const joined = () =>
    trySh(o.on, `iw dev ${IF} station dump 2>/dev/null | grep -q 'authorized:[[:space:]]*yes' && echo yes`) === 'yes';
  const ip = await waitFor(
    () => (joined() && trySh(o.leaseFrom, `awk 'tolower($2) == "${mac}" { print $3 }' /tmp/dhcp.leases`)) || '',
    80_000
  );
  if (!ip) {
    await leave();
    throw new Error(`the test device got no address from ${o.leaseFrom}: ${(await held).slice(-300)}`);
  }
  const net = ip.split('.').slice(0, 3).join('.');
  // The kernel takes no next hop that is its own address, so a free one stands for the gateway's port.
  const hop = o.behind ? `${net}.78` : o.gateway;
  sh(
    o.on,
    `for f in arp_ignore accept_local; do cat ${LAN}/$f > /tmp/hil.$f; done; echo 1 > ${LAN}/arp_ignore
ip addr add ${ip}/32 dev ${IF}
${
  o.behind
    ? `echo 1 > ${LAN}/accept_local
nft add table inet hil_station; nft add chain inet hil_station out '{ type filter hook output priority raw; }'; nft add rule inet hil_station out oifname ${IF} notrack`
    : ''
}
ip route add ${hop}/32 dev ${IF} src ${ip} table 177
ip route add default via ${hop} dev ${IF} src ${ip} onlink table 177
ip rule add from ${ip} iif lo lookup 177 prio 177`
  );
  if (o.behind)
    neighbour(o.on, 'NEWNEIGH', { dev: IF, dst: hop, lladdr: sh(o.on, 'cat /sys/class/net/br-lan/address') });
  const run = (cmd: string, timeoutMs?: number) => sh(o.on, `L=${ip}; ${cmd}`, timeoutMs);
  return {
    mac,
    ip,
    sh: run,
    online: () => run('ping -c 2 -W 2 -I $L 1.1.1.1 >/dev/null 2>&1 && echo ok || echo no') === 'ok',
    leave
  };
}
