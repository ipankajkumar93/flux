// Extra test networks on a router, written over SSH as sections hil_…: something to hear, to join or to crowd a channel
// with. The caller takes the configs first (takeBoth) and puts them back (putBoth).
import { expect } from '@playwright/test';
import { sh, uciChanges, waitFor } from './router';
import { q } from './wifiClient';

export interface TestNet {
  /** Section name, hil_… */
  id: string;
  radio: string;
  ssid: string;
  /** null = open */
  key: string | null;
  /** More options of the section. Without `network` it is part of no network of the router. */
  opts?: Record<string, string>;
}

export function writeNets(ip: string, nets: TestNet[]): void {
  expect(uciChanges(ip), `nothing staged on ${ip}`).toBe('');
  const cmds = nets.flatMap((n) => {
    if (!/^hil_\w+$/.test(n.id)) throw new Error(`no test section: ${n.id}`);
    const o: Record<string, string> = {
      device: n.radio,
      mode: 'ap',
      network: 'hilnone',
      ssid: n.ssid,
      encryption: n.key === null ? 'none' : 'psk2',
      ...(n.key === null ? {} : { key: n.key }),
      ...n.opts
    };
    return [`wireless.${n.id}=wifi-iface`, ...Object.entries(o).map(([k, v]) => `wireless.${n.id}.${k}=${v}`)];
  });
  sh(ip, `${cmds.map((c) => `uci set ${q(c)}`).join(' && ')} && uci commit wireless && wifi reload`);
}

interface WifiStatus {
  [radio: string]: { up: boolean; interfaces: { section: string; ifname?: string }[] };
}
/** Interface and MAC address of a section that is up, or null. */
export function netOnAir(ip: string, section: string): { dev: string; mac: string } | null {
  const st = JSON.parse(sh(ip, 'ubus call network.wireless status')) as WifiStatus;
  const dev = Object.values(st)
    .flatMap((r) => r.interfaces)
    .find((i) => i.section === section)?.ifname;
  if (!dev) return null;
  const mac = sh(ip, `iw dev ${dev} info 2>/dev/null | awk '/addr/{a=$2} /ssid/{print a}'`);
  return mac ? { dev, mac: mac.toLowerCase() } : null;
}
export async function netsUp(ip: string, ids: string[], ms = 90_000): Promise<Record<string, string>> {
  const all = () => ids.every((id) => netOnAir(ip, id));
  expect(await waitFor(all, ms), `on the air at ${ip}: ${ids.join(', ')}`).toBe(true);
  return Object.fromEntries(ids.map((id) => [id, netOnAir(ip, id)!.mac]));
}
