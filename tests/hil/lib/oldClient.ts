// A Wi-Fi client that knows nothing of 802.11r and 802.11v, as an old phone or a smart plug: one radio of router `on`
// joins `at` and never answers a request to move. Runtime only.
import { expect } from '@playwright/test';
import { sh, trySh, ubus, waitFor } from './router';
import { q } from './wifiClient';

const DEV = 'hilold';

export interface OldClient {
  mac: string;
  /** Seconds since it joined, as the access point counts them; -1 = not joined. */
  joinedFor(): number;
  /** dBm at the access point. */
  signal(): number;
  /** What the access point knows of it: roaming help it announced. */
  knows: { k: boolean; v: boolean; r: boolean };
  leave(): void;
}

export async function joinOld(o: {
  on: string;
  at: string;
  dev: string;
  mac: string;
  ssid: string;
  key: string;
}): Promise<OldClient> {
  const phy = o.dev.split('-')[0]!;
  const bssid = sh(o.at, `cat /sys/class/net/${o.dev}/address`);
  const conf = `disable_btm=1\nnetwork={\n  ssid=${JSON.stringify(o.ssid)}\n  scan_ssid=1\n  bssid=${bssid}\n  key_mgmt=WPA-PSK\n  psk=${JSON.stringify(o.key)}\n  ieee80211w=0\n}\n`;
  const leave = () =>
    void trySh(
      o.on,
      `kill $(cat /var/run/${DEV}.pid 2>/dev/null) 2>/dev/null; sleep 1; iw dev ${DEV} del 2>/dev/null; rm -f /tmp/${DEV}.conf /var/run/${DEV}.pid; true`
    );
  leave();
  sh(
    o.on,
    `iw phy ${phy} interface add ${DEV} type managed && ip link set ${DEV} address ${o.mac} && ip link set ${DEV} up
(umask 077; printf '%s' ${q(conf)} > /tmp/${DEV}.conf)
wpa_supplicant -B -P /var/run/${DEV}.pid -i ${DEV} -c /tmp/${DEV}.conf >/dev/null`
  );
  const station = () => trySh(o.at, `iw dev ${o.dev} station get ${o.mac}`) ?? '';
  const joinedFor = () =>
    /authorized:\s*yes/.test(station()) ? Number(/connected time:\s*(\d+)/.exec(station())?.[1] ?? -1) : -1;
  if (!(await waitFor(() => joinedFor() >= 0, 60_000))) {
    leave();
    throw new Error(`the old client did not join ${o.at}`);
  }
  interface Seen {
    rrm?: number[];
    extended_capabilities?: number[];
  }
  const seen = ubus<{ clients: Record<string, Seen> }>(o.at, `hostapd.${o.dev}`, 'get_clients').clients[o.mac];
  expect(seen, 'the access point lists it').toBeTruthy();
  const roams = sh(
    o.at,
    `iw dev ${o.dev} station get ${o.mac} >/dev/null; logread | grep '${o.mac}' | grep -c 'auth_alg=ft'; true`
  );
  return {
    mac: o.mac,
    joinedFor,
    signal: () =>
      Number(/signal avg:\s*(-?\d+)/.exec(station())?.[1] ?? /signal:\s*(-?\d+)/.exec(station())?.[1] ?? NaN),
    knows: {
      k: (seen!.rrm ?? []).some((b) => b !== 0),
      v: ((seen!.extended_capabilities?.[2] ?? 0) & 8) !== 0,
      r: roams !== '0'
    },
    leave
  };
}
