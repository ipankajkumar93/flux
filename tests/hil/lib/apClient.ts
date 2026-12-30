// A Wi-Fi client of the access point R2 (the Gateway's 2.4 GHz radio joins R2's main network), and access points that
// exist only in the Gateway's list, for rows that need a second or an unreachable one.
import { expect } from '@playwright/test';
import { apBssidOf } from './dut';
import { AP, GW, mainWifi, sh, shIn, trySh, uciGet, waitFor } from './router';
import { cleanupProbe, probeWifiHeld, releaseProbe } from './wifiClient';

const MESH_PEERS = ['/tmp/flux-mesh-peers.json', '/etc/flux/mesh-peers.json'];

/** MAC addresses (upper case) of the devices on the access point radios of a router. */
export const stationsOf = (ip: string): string[] =>
  sh(
    ip,
    `for i in $(iw dev | awk '/Interface/{i=$2} /type AP$/{print i}'); do iw dev $i station dump | awk '/^Station/{print toupper($2)}'; done | sort -u`
  )
    .split('\n')
    .filter(Boolean);

export interface HeldClient {
  mac: string;
  stop(): Promise<void>;
}

export async function holdClientOnAp(mac = '02:48:49:4c:00:31', holdSec = 900): Promise<HeldClient> {
  cleanupProbe(GW);
  trySh(GW, 'rm -f /tmp/hilsta.stop');
  const sec = mainWifi(AP, 'radio0');
  const ssid = uciGet(AP, `${sec}.ssid`);
  const bssid = apBssidOf(AP, ssid, 'phy0');
  expect(bssid, 'the access point sends its main network on 2.4 GHz').not.toBe('');
  const held = probeWifiHeld(GW, 'phy0', ssid, uciGet(AP, `${sec}.key`), holdSec, mac, bssid).then(
    (p) => p.detail,
    (e: Error) => e.message
  );
  const stop = async () => {
    releaseProbe(GW);
    await held;
    cleanupProbe(GW);
    trySh(GW, 'rm -f /tmp/hilsta.stop');
  };
  if (!(await waitFor(() => stationsOf(AP).includes(mac.toUpperCase()), 100_000, 3000))) {
    await stop();
    throw new Error(`the Wi-Fi client did not join the access point: ${(await held).slice(-300)}`);
  }
  return { mac: mac.toUpperCase(), stop };
}

/** An address of the LAN that nothing answers and no lease or static address uses. */
export function freeAddress(from = 230): string {
  const net = GW.split('.').slice(0, 3).join('.');
  for (let n = from; n > 200; n--) {
    const ip = `${net}.${n}`;
    const used = sh(
      GW,
      `ping -c1 -W1 ${ip} >/dev/null 2>&1 && echo used; grep -c ' ${ip} ' /tmp/dhcp.leases | grep -v '^0$'; uci show dhcp | grep -F "'${ip}'"; true`
    );
    if (!used) return ip;
  }
  throw new Error('no free address');
}

/** Lists an access point on the Gateway that does not answer, as one that is switched off. */
export function listOfflineAp(name: string, ip: string, mode: 'adopt' | 'monitor' = 'adopt'): void {
  const entry = {
    name,
    ip,
    mac: '02:48:49:4C:00:77',
    port: '',
    role: 'agent',
    backhaul: 'wired',
    mode,
    profile_rev: '',
    flux_version: uciFluxVersion(),
    online: false,
    self: false,
    paired: 'yes'
  };
  for (const path of MESH_PEERS)
    shIn(
      GW,
      `cat > /tmp/hil-peer.json; HIL_PATH=${path} ucode -e 'import { readfile, writefile } from "fs"; let p = getenv("HIL_PATH"), c = json(readfile(p) || "{}"), e = json(readfile("/tmp/hil-peer.json")); c[e.ip] = e; writefile(p, sprintf("%J\\n", c));'; rm -f /tmp/hil-peer.json`,
      JSON.stringify(entry)
    );
}
export function unlistAp(ip: string): void {
  for (const path of MESH_PEERS)
    sh(
      GW,
      `[ ! -s ${path} ] || HIL_PATH=${path} HIL_IP=${ip} ucode -e 'import { readfile, writefile } from "fs"; let p = getenv("HIL_PATH"), c = json(readfile(p)); delete c[getenv("HIL_IP")]; writefile(p, sprintf("%J\\n", c));'`
    );
}
const uciFluxVersion = () =>
  sh(GW, `apk list --installed flux-mesh 2>/dev/null | sed -n 's/^flux-mesh-\\([0-9][^ ]*\\) .*/\\1/p'`);
