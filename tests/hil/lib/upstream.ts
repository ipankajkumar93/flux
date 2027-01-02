// A "main router" made on `host` for the other router to connect to: a Wi-Fi network with a range and DHCP of its own
// and internet through host, or one that is part of host's LAN (for a bridge). Written over SSH; the caller puts the
// configs back (configSnapshot + restoreConfigs).
import { expect } from '@playwright/test';
import { sh, trySh, uciChanges, waitFor } from './router';
import { netsUp, type TestNet } from './testNets';
import { q } from './wifiClient';

export const UP = { id: 'hil_main', ssid: 'FluxHIL-main', key: 'hil-Main-9253' };

export interface Upstream extends Partial<TestNet> {
  radio: string;
  /** a.b.c of its own range, or 'lan' to be part of the host's LAN. */
  net: string;
  /** Last number of the host's own address there. */
  host?: number;
}
/** Returns the BSSID. */
export async function startUpstream(host: string, u: Upstream): Promise<string> {
  expect(uciChanges(host), `nothing staged on ${host}`).toBe('');
  const own = u.net !== 'lan';
  const key = u.key === undefined ? UP.key : u.key;
  const set: Record<string, string> = {
    'wireless.hil_main': 'wifi-iface',
    'wireless.hil_main.device': u.radio,
    'wireless.hil_main.mode': 'ap',
    'wireless.hil_main.network': own ? 'hil_main' : 'lan',
    'wireless.hil_main.ssid': u.ssid ?? UP.ssid,
    'wireless.hil_main.encryption': key === null ? 'none' : 'psk2',
    ...(key === null ? {} : { 'wireless.hil_main.key': key }),
    ...Object.fromEntries(Object.entries(u.opts ?? {}).map(([k, v]) => [`wireless.hil_main.${k}`, v])),
    ...(own
      ? {
          'network.hil_brmain': 'device',
          'network.hil_brmain.name': 'br-hilmain',
          'network.hil_brmain.type': 'bridge',
          'network.hil_brmain.bridge_empty': '1',
          'network.hil_main': 'interface',
          'network.hil_main.device': 'br-hilmain',
          'network.hil_main.proto': 'static',
          'network.hil_main.ipaddr': `${u.net}.${u.host ?? 1}/24`,
          'dhcp.hil_main': 'dhcp',
          'dhcp.hil_main.interface': 'hil_main',
          'dhcp.hil_main.start': '100',
          'dhcp.hil_main.limit': '50',
          'dhcp.hil_main.leasetime': '1h',
          'firewall.hil_main': 'zone',
          'firewall.hil_main.name': 'hilmain',
          'firewall.hil_main.network': 'hil_main',
          'firewall.hil_main.input': 'ACCEPT',
          'firewall.hil_main.output': 'ACCEPT',
          'firewall.hil_main.forward': 'REJECT',
          'firewall.hil_mainfwd': 'forwarding',
          'firewall.hil_mainfwd.src': 'hilmain',
          'firewall.hil_mainfwd.dest': 'wan'
        }
      : {})
  };
  sh(
    host,
    `${Object.entries(set)
      .map(([k, v]) => `uci set ${q(`${k}=${v}`)}`)
      .join(' && ')} && uci commit
${own ? '/etc/init.d/network reload; /etc/init.d/firewall reload >/dev/null 2>&1; /etc/init.d/dnsmasq reload; ' : ''}wifi reload; true`,
    90_000
  );
  const mac = (await netsUp(host, [UP.id]))[UP.id]!;
  if (own)
    expect(
      await waitFor(
        () => trySh(host, `ip -4 -o addr show dev br-hilmain | grep -c '${u.net}.${u.host ?? 1}/' ; true`) === '1',
        30_000
      ),
      'its range is up'
    ).toBe(true);
  return mac;
}

/** The upstream disappears / comes back, as when somebody switches it off and on. */
export function upstreamOff(host: string, off: boolean): void {
  sh(
    host,
    `${off ? 'uci set wireless.hil_main.disabled=1' : 'uci -q delete wireless.hil_main.disabled'}; uci commit wireless; wifi reload`
  );
}
