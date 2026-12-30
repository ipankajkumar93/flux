// A device on the access point's Wi-Fi with internet through the Gateway: R1's 2.4 GHz radio joins R2, and only this
// client's packets go over the air to R2, down its cable and into R1's LAN port, where R1 treats them as those of any
// other device. R1 is both ends here, so it must take packets from an address of its own on br-lan for that time.
// Runtime only; stop() takes everything away. What comes back is delivered on R1 itself, so uploads, pauses and blocks
// (which look at packets on their way out) are real here, download limits are not.
import { apBssidOf } from './dut';
import { freeLanIp } from './outside';
import { AP, GW, mainWifi, sh, shIn, trySh, uciGet } from './router';
import { cleanupProbe, probeWifiHeld, releaseProbe } from './wifiClient';

const LAN = '/proc/sys/net/ipv4/conf/br-lan';

export interface ApDevice {
  mac: string;
  ip: string;
  online(): boolean;
  /** Uploads as fast as it can for `sec` seconds; returns what left through the uplink in Mbit/s. */
  uploadMbps(sec?: number): number;
  stop(): Promise<void>;
}

const clean = () =>
  trySh(
    GW,
    `nft delete table inet hil_loop 2>/dev/null; for k in accept_local arp_ignore; do [ -s /tmp/hil.$k ] && cat /tmp/hil.$k > ${LAN}/$k; rm -f /tmp/hil.$k; done
[ -e /tmp/hil-up.pid ] && kill $(cat /tmp/hil-up.pid) 2>/dev/null; rm -f /tmp/hil-up.pid /tmp/hil-up.bin; ip neigh flush dev hilsta nud permanent 2>/dev/null; true`
  );

/** Leaves nothing of an aborted run. */
export function dropApDevice(): void {
  clean();
  releaseProbe(GW);
  cleanupProbe(GW);
  trySh(GW, 'rm -f /tmp/hilsta.stop');
}

export async function joinAp(mac: string, holdSec = 900): Promise<ApDevice> {
  const wifi = mainWifi(AP);
  const ssid = uciGet(AP, `${wifi}.ssid`);
  const bssid = apBssidOf(AP, ssid);
  if (!bssid) throw new Error('the access point has no main Wi-Fi at 2.4 GHz');
  const low = mac.toLowerCase();
  const held = probeWifiHeld(GW, 'phy0', ssid, uciGet(AP, `${wifi}.key`), holdSec, low, bssid).then(
    (p) => p.detail,
    (e: Error) => e.message
  );
  const stop = async () => {
    clean();
    releaseProbe(GW);
    await held;
    cleanupProbe(GW);
    trySh(GW, 'rm -f /tmp/hilsta.stop');
  };
  let ip = '';
  for (let i = 0; i < 40 && !ip; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const joined = trySh(GW, "iw dev hilsta station dump 2>/dev/null | grep -q 'authorized:[[:space:]]*yes' && echo y");
    if (joined !== 'y' || i < 4) continue;
    ip = sh(GW, `awk 'tolower($2) == "${low}" { print $3 }' /tmp/dhcp.leases`);
  }
  if (!ip) {
    await stop();
    throw new Error(`no address for the device on the access point: ${(await held).slice(-300)}`);
  }
  // The next hop is an address nobody has, with the MAC of R1's LAN: a router's own address cannot be one.
  const hop = freeLanIp([ip]);
  shIn(
    GW,
    'nft -f -',
    'table inet hil_loop { chain out { type filter hook output priority -300; oifname "hilsta" notrack; }; }\n'
  );
  sh(
    GW,
    `for k in accept_local arp_ignore; do cat ${LAN}/$k > /tmp/hil.$k; echo 1 > ${LAN}/$k; done
ip addr add ${ip}/32 dev hilsta
ip neigh replace ${hop} lladdr $(cat /sys/class/net/br-lan/address) dev hilsta nud permanent
ip route add default via ${hop} dev hilsta src ${ip} onlink table 177
ip rule add from ${ip} lookup 177 prio 177`
  );
  return {
    mac: mac.toUpperCase(),
    ip,
    online: () => trySh(GW, `ping -c 2 -W 2 -I ${ip} 1.1.1.1 >/dev/null 2>&1 && echo ok`) === 'ok',
    uploadMbps: (sec = 10) =>
      (Number(
        sh(
          GW,
          `dd if=/dev/zero of=/tmp/hil-up.bin bs=1024 count=40000 2>/dev/null
(curl -s -o /dev/null --interface ${ip} --data-binary @/tmp/hil-up.bin https://speed.cloudflare.com/__up >/dev/null 2>&1 & echo $! > /tmp/hil-up.pid)
sleep 4; f=/sys/class/net/$(ip -4 route get 1.1.1.1 | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p')/statistics/tx_bytes
a=$(cat $f); sleep ${sec}; b=$(cat $f); kill $(cat /tmp/hil-up.pid) 2>/dev/null; rm -f /tmp/hil-up.pid /tmp/hil-up.bin
echo $(( (b - a) / ${sec} ))`,
          90_000
        )
      ) *
        8) /
      1e6,
    stop
  };
}
