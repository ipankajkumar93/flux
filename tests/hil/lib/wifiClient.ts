// Phase 7 HIL: a router acts as the Wi-Fi test client (user choice: "routers verify each other").
// A temporary runtime-only station interface on the probe router's radio (no UCI change, removed
// afterwards) scans for an SSID and tries to join it with a key, the way a phone would.
import { execFile } from 'node:child_process';
import { sh, trySh, SSH_OPTS } from './router';

export interface WifiProbe {
  seen: boolean; // SSID found in a scan
  joined: boolean; // associated + authenticated with the given key
  lease: string; // IPv4 address offered by DHCP after joining ('' when not asked or none)
  leaseServer: string; // DHCP server that gave it
  bssid: string;
  freq: string;
  detail: string;
  /** Output of `reach` (see probeWifi), one `name:ok|fail` per target. */
  reach: Record<string, boolean>;
}

const IFACE = 'hilsta';
/** Its presence ends a held client early (releaseProbe). */
const STOP = '/tmp/hilsta.stop';
export const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * @param probeIp  router used as the client
 * @param phy      its radio (phy0 = 2.4 GHz, phy1 = 5 GHz on the lab boards)
 * @param key      null = open network ('owe' = Enhanced Open); 'sae' / 'psk' choose the key management offered to the AP
 * @param pinBssid join only this AP (lower-case MAC), when the same SSID runs on several routers
 * @param mac      fixed client MAC (locally administered), e.g. to test a MAC filter; default random
 * @param reach    with dhcp: name → IPv4 to ping FROM the leased address, as a client on that network
 *                 would. No netns on the lab routers, so the lease is put on the probe interface and a
 *                 `from <lease>` policy rule (table 177) routes only that source via the AP's gateway;
 *                 the probe router's own traffic is untouched. Removed afterwards.
 *                 A name that starts with `dns` asks that address for a name (only the network's own router
 *                 address), `web` opens its HTTPS page.
 */
export function probeWifi(
  probeIp: string,
  phy: string,
  ssid: string,
  key: string | null,
  keyMgmt: 'psk' | 'sae' | 'owe' = 'psk',
  dhcp = false,
  pinBssid = '',
  mac = '',
  reach: Record<string, string> = {}
): WifiProbe {
  const { script, parse } = buildProbe(phy, ssid, key, keyMgmt, dhcp, pinBssid, mac, reach, 0);
  return parse(sh(probeIp, script, 90_000));
}

/**
 * Like probeWifi, but the client stays joined for `holdSec` after DHCP (so the AP side can be checked
 * while it is there), without blocking: resolves once it has left again.
 */
export function probeWifiHeld(
  probeIp: string,
  phy: string,
  ssid: string,
  key: string | null,
  holdSec: number,
  mac = '',
  pinBssid = ''
): Promise<WifiProbe> {
  const { script, parse } = buildProbe(phy, ssid, key, 'psk', true, pinBssid, mac, {}, holdSec);
  return new Promise((resolve, reject) => {
    execFile(
      'ssh',
      [...SSH_OPTS, `root@${probeIp}`, script],
      { encoding: 'utf8', timeout: (holdSec + 120) * 1000 },
      (err, out) => (err ? reject(err) : resolve(parse(out)))
    );
  });
}

function buildProbe(
  phy: string,
  ssid: string,
  key: string | null,
  keyMgmt: 'psk' | 'sae' | 'owe' = 'psk',
  dhcp = false,
  pinBssid = '',
  mac = '',
  reach: Record<string, string> = {},
  holdSec = 0
): { script: string; parse: (out: string) => WifiProbe } {
  for (const [n, ip] of Object.entries(reach)) {
    if (!/^\w+$/.test(n) || !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error(`bad reach target ${n}=${ip}`);
  }
  const reachCmds = Object.entries(reach)
    .map(([n, ip]) => {
      // Bound to the lease, or the probe router would ask over its own LAN. `dns` cannot be bound: only for an address
      // of the leased subnet, which is connected on the probe interface.
      const cmd = n.startsWith('dns')
        ? `nslookup openwrt.org ${ip}`
        : n.startsWith('web')
          ? `curl -sk -m 5 --interface "$L" -o /dev/null https://${ip}/`
          : `ping -c 2 -W 2 -I "$L" ${ip}`;
      return `${cmd} >/dev/null 2>&1 && echo "REACH:${n}:ok" || echo "REACH:${n}:fail"`;
    })
    .join('\n');
  const pin = pinBssid.toLowerCase();
  if (mac && !/^0[26ae](:[0-9a-f]{2}){5}$/.test(mac)) throw new Error(`bad client MAC ${mac}`);
  if (pin && !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(pin)) throw new Error(`bad BSSID ${pinBssid}`);
  const net =
    key === null
      ? keyMgmt === 'owe'
        ? 'key_mgmt=OWE\n  ieee80211w=2'
        : 'key_mgmt=NONE'
      : keyMgmt === 'sae'
        ? `key_mgmt=SAE\n  sae_password=${JSON.stringify(key)}\n  ieee80211w=2`
        : `key_mgmt=WPA-PSK\n  psk=${JSON.stringify(key)}\n  ieee80211w=1`;
  const conf = `ctrl_interface=/var/run/hilsta\nnetwork={\n  ssid=${JSON.stringify(ssid)}\n  scan_ssid=1\n${pin ? `  bssid=${pin}\n` : ''}  ${net}\n}\n`;
  // An old stop request goes first of all: one made while the client is still joining must count.
  const script = `
set +e
rm -f ${STOP}
iw dev ${IFACE} del 2>/dev/null; kill $(cat /var/run/hilsta.pid 2>/dev/null) 2>/dev/null
iw phy ${phy} interface add ${IFACE} type managed || { echo "ERR add"; exit 0; }
# Own locally administered MAC: the radio's MAC may already be used by another vif (e.g. a STA uplink).
ip link set ${IFACE} address ${mac ? mac : `02:$(hexdump -n5 -e '5/1 ":%02x"' /dev/urandom | cut -c2-)`}
ip link set ${IFACE} up || { echo "ERR up"; iw dev ${IFACE} del; exit 0; }
printf '%s' ${q(conf)} > /tmp/hilsta.conf
pick() { awk -v s=${q(ssid)} -v p=${q(pin)} '/^BSS /{b=$2} /freq:/{f=$2} /SSID: /{sub(/^[ \\t]*SSID: /,""); if ($0==s && (p=="" || index(b,p)==1)) {print b" "f; exit}}'; }
SCAN=$(iw dev ${IFACE} scan flush ssid ${q(ssid)} 2>&1 | pick)
# Passive-only channels (world regdomain, DFS) send no probe requests: fall back to a full passive scan.
[ -n "$SCAN" ] || SCAN=$(iw dev ${IFACE} scan flush passive 2>&1 | pick)
echo "SCAN:$SCAN"
wpa_supplicant -B -P /var/run/hilsta.pid -i ${IFACE} -c /tmp/hilsta.conf >/dev/null 2>&1
# "Connected to" appears at association, before the 4-way handshake; only an authorized
# station has the key right. Require authorized, then still authorized 3 s later.
AUTH=no; i=0
while [ $i -lt 25 ]; do
  if iw dev ${IFACE} station dump 2>/dev/null | grep -q 'authorized:[[:space:]]*yes'; then
    sleep 3; iw dev ${IFACE} station dump 2>/dev/null | grep -q 'authorized:[[:space:]]*yes' && AUTH=yes; break
  fi
  sleep 1; i=$((i+1))
done
echo "AUTH:$AUTH"
# DHCP: ask for a lease without configuring anything (the script is /bin/true).
${dhcp ? `[ "$AUTH" = yes ] && D=$(udhcpc -i ${IFACE} -n -q -t 4 -T 3 -s /bin/true 2>&1 | sed -n 's/.*lease of \\([0-9.]*\\) obtained from \\([0-9.]*\\).*/\\1 \\2/p' | head -1) && echo "DHCP:$D"` : ''}
${
  dhcp && reachCmds
    ? `if [ -n "$D" ]; then
L=\${D% *}; S=\${D#* }
ip addr add "$L/24" dev ${IFACE}
ip rule add from "$L" lookup 177 prio 177
ip route add default via "$S" dev ${IFACE} table 177
${reachCmds}
ip rule del from "$L" lookup 177 prio 177; ip route flush table 177
fi`
    : ''
}
echo "LINK:$(iw dev ${IFACE} link 2>/dev/null | tr '\\n' ' ')"
${holdSec > 0 ? `i=0; while [ $i -lt ${Math.trunc(holdSec)} ] && [ ! -e ${STOP} ]; do sleep 1; i=$((i+1)); done; rm -f ${STOP}` : ''}
kill $(cat /var/run/hilsta.pid 2>/dev/null) 2>/dev/null; sleep 1
iw dev ${IFACE} del 2>/dev/null; rm -f /tmp/hilsta.conf /var/run/hilsta.pid; rm -rf /var/run/hilsta
while ip rule del prio 177 2>/dev/null; do :; done; ip route flush table 177 2>/dev/null
true # iproute2 (not busybox) exits 2 when table 177 never existed
`;
  const parse = (out: string): WifiProbe => {
    const scan = /SCAN:(\S*)\s?(\S*)/.exec(out);
    const link = /LINK:(.*)/.exec(out)?.[1] ?? '';
    return {
      seen: Boolean(scan?.[1]),
      joined: /AUTH:yes/.test(out) && (pin ? link.includes(`Connected to ${pin}`) : /Connected to/.test(link)),
      lease: /DHCP:(\S+)/.exec(out)?.[1] ?? '',
      leaseServer: /DHCP:\S+ (\S+)/.exec(out)?.[1] ?? '',
      bssid: (scan?.[1] ?? '').replace(/\(.*$/, ''),
      freq: scan?.[2] ?? '',
      detail: out.slice(-400),
      reach: Object.fromEntries([...out.matchAll(/REACH:(\w+):(ok|fail)/g)].map((m) => [m[1]!, m[2] === 'ok']))
    };
  };
  return { script, parse };
}

/** Lets a held client (probeWifiHeld) leave now instead of at the end of its time. */
export function releaseProbe(probeIp: string): void {
  trySh(probeIp, `touch ${STOP}`);
}

/** Removes a leftover probe interface (after an aborted run). */
export function cleanupProbe(probeIp: string): void {
  trySh(
    probeIp,
    `kill $(cat /var/run/hilsta.pid 2>/dev/null) 2>/dev/null; iw dev ${IFACE} del 2>/dev/null; while ip rule del prio 177 2>/dev/null; do :; done; ip route flush table 177 2>/dev/null; true`
  );
}
