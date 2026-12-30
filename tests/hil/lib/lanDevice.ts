// A real device on the Gateway's main Wi-Fi with its own internet traffic: R2's 2.4 GHz radio joins R1 with a MAC of
// its own, and only that client's traffic goes out through R1's Wi-Fi. Runtime only: nothing is written to R2's
// configuration and stop() takes everything away. The laptop cannot do this (its internet is not behind R1).
import { AP, GW, sh, trySh } from './router';
import { cleanupProbe, probeWifiHeld, releaseProbe } from './wifiClient';

const IF = 'hilsta';
const HOST = 'speed.cloudflare.com'; // the server Flux's own speed test uses
const ARP = '/proc/sys/net/ipv4/conf/br-lan/arp_ignore';

export interface LanDevice {
  mac: string;
  ip: string;
  /** Can it reach the internet right now (a new connection)? */
  online(): boolean;
  /** Bytes per second over `sec` seconds. */
  rate(dir: 'rx' | 'tx', sec?: number): number;
  /** Bytes per second leaving R1's uplink: what really got through, without what R1 dropped. */
  uplinkRate(sec?: number): number;
  /** One long, slow download over a single connection (about 0.3 MB/s), in the background. */
  startDownload(): void;
  /** Uploads as fast as it can, in the background. */
  startUpload(): void;
  stopTraffic(): void;
  stop(): Promise<void>;
}

const STOP_TRAFFIC =
  '[ -e /tmp/hil-traffic.pid ] && kill $(cat /tmp/hil-traffic.pid) 2>/dev/null; rm -f /tmp/hil-traffic.pid /tmp/hil.zero';

const clean = () => {
  trySh(
    AP,
    `${STOP_TRAFFIC}; nft delete table inet hil_device 2>/dev/null; while ip rule del prio 177 2>/dev/null; do :; done; ip route flush table 177 2>/dev/null; [ -e /tmp/hil.arp ] && cat /tmp/hil.arp > ${ARP}; rm -f /tmp/hil.arp; true`
  );
};

export async function joinLan(mac = '02:00:5e:44:55:66', holdSec = 1500): Promise<LanDevice> {
  const sec = sh(GW, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.device='radio0'$/\\1/p"`)
    .split('\n')
    .find((s) => sh(GW, `uci -q get wireless.${s}.mode; uci -q get wireless.${s}.network`) === 'ap\nlan');
  if (!sec) throw new Error('no main Wi-Fi on R1 at 2.4 GHz');
  const ssid = sh(GW, `uci get wireless.${sec}.ssid`);
  const key = sh(GW, `uci get wireless.${sec}.key`);
  const bssid = sh(GW, `iw dev | awk '/Interface/{i=$2} /addr/{a=$2} /type AP/{if (i ~ /^phy0/) {print a; exit}}'`);
  const held = probeWifiHeld(AP, 'phy0', ssid, key, holdSec, mac, bssid).then(
    (p) => p.detail,
    (e: Error) => e.message
  );
  // R1 may still list the lease of an earlier join: only an address of a client that is on the Wi-Fi now counts.
  const joined = () =>
    trySh(AP, `iw dev ${IF} station dump 2>/dev/null | grep -q 'authorized:[[:space:]]*yes' && echo yes`) === 'yes';
  let ip = '';
  for (let i = 0; i < 40 && !ip; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    if (!joined()) continue;
    ip = sh(GW, `awk 'tolower($2) == "${mac}" { print $3 }' /tmp/dhcp.leases`);
  }
  const stop = async () => {
    clean();
    releaseProbe(AP);
    await held;
    cleanupProbe(AP);
    trySh(AP, 'rm -f /tmp/hilsta.stop');
  };
  if (!ip) {
    await stop();
    throw new Error(`the test device got no address from R1: ${(await held).slice(-300)}`);
  }
  // R2 must not look like an access point at this address, nor answer for it over its cable.
  sh(
    AP,
    `cat ${ARP} > /tmp/hil.arp; echo 1 > ${ARP}
nft -f - <<'EOF'
table inet hil_device { chain input { type filter hook input priority -300; ip daddr ${ip} tcp flags & (syn|ack) == syn drop; ip daddr ${ip} udp dport != 32768-65535 drop; }; }
EOF
ip addr add ${ip}/32 dev ${IF}
ip route add ${GW}/32 dev ${IF} src ${ip} table 177
ip route add default via ${GW} dev ${IF} src ${ip} onlink table 177
ip rule add from ${ip} lookup 177 prio 177`
  );
  const online = () => trySh(AP, `ping -c 2 -W 2 -I ${ip} 1.1.1.1 >/dev/null 2>&1 && echo ok`) === 'ok';
  let up = false;
  for (let i = 0; i < 10 && !up; i++) {
    up = online();
    if (!up) await new Promise((r) => setTimeout(r, 2000));
  }
  if (!up) {
    await stop();
    throw new Error(`the test device ${ip} has no internet through R1`);
  }
  const start = (args: string) =>
    sh(
      AP,
      `${STOP_TRAFFIC}; (curl -s -o /dev/null --interface ${ip} ${args} >/dev/null 2>&1 & echo $! > /tmp/hil-traffic.pid)`
    );
  return {
    mac: mac.toUpperCase(),
    ip,
    online,
    rate: (dir, secs = 6) =>
      Number(
        sh(
          AP,
          `f=/sys/class/net/${IF}/statistics/${dir}_bytes; a=$(cat $f); sleep ${secs}; b=$(cat $f); echo $(( (b - a) / ${secs} ))`
        )
      ),
    uplinkRate: (secs = 6) =>
      Number(
        sh(
          GW,
          `f=/sys/class/net/$(ip -4 route get 1.1.1.1 | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p')/statistics/tx_bytes; a=$(cat $f); sleep ${secs}; b=$(cat $f); echo $(( (b - a) / ${secs} ))`
        )
      ),
    startDownload: () => start(`--limit-rate 300k 'https://${HOST}/__down?bytes=90000000'`),
    startUpload: () => {
      sh(AP, `${STOP_TRAFFIC}; dd if=/dev/zero of=/tmp/hil.zero bs=1024 count=60000 2>/dev/null`);
      sh(
        AP,
        `(curl -s -o /dev/null --interface ${ip} --data-binary @/tmp/hil.zero 'https://${HOST}/__up' >/dev/null 2>&1 & echo $! > /tmp/hil-traffic.pid)`
      );
    },
    stopTraffic: () => void trySh(AP, `${STOP_TRAFFIC}; true`),
    stop
  };
}
