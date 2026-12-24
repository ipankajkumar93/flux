// Runtime capability & feature detection via ubus `list` and `file.stat`.
// Never assumes an optional OpenWrt package or ubus method exists without checking.
import { writable } from 'svelte/store';
import { defaultUbusClient, listObjects, type UbusClient } from './ubus';
import { FileStat, callChecked } from './schemas';

export interface Capabilities {
  probed: boolean;
  objects: Record<string, Record<string, unknown>>;
  hasIwinfo: boolean;
  hasLuciRpc: boolean;
  hasLuci: boolean;       // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"list","params":["SESSION","luci"]}'
  hasRc: boolean;         // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"list","params":["SESSION","rc"]}'
  hasRpcSys: boolean;
  hasMesh: boolean;
  hasMonitor: boolean;
  hasMwan3: boolean;
  hasHostapd: boolean;
  pm: 'apk' | null;
  bins: {
    wg: boolean;
    traceroute: boolean;
    nslookup: boolean;
    dmesg: boolean;
    ping: boolean;
    etherwake: boolean;
  };
}

const EMPTY_CAPS: Capabilities = {
  probed: false,
  objects: {},
  hasIwinfo: false,
  hasLuciRpc: false,
  hasLuci: false,
  hasRc: false,
  hasRpcSys: false,
  hasMesh: false,
  hasMonitor: false,
  hasMwan3: false,
  hasHostapd: false,
  pm: null,
  bins: {
    wg: false,
    traceroute: false,
    nslookup: false,
    dmesg: false,
    ping: false,
    etherwake: false
  }
};

export const capabilities = writable<Capabilities>(EMPTY_CAPS);

/** True when any of the paths exists (file.stat); false when missing or not readable. */
export async function statExists(paths: string[], client: UbusClient = defaultUbusClient): Promise<boolean> {
  for (const path of paths) {
    try {
      // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","file","stat",{"path":"/usr/bin/apk"}]}'
      const r = await callChecked(FileStat, 'file', 'stat', { path }, { retries: 0 }, client);
      if (r.type || r.size != null || r.inode != null) return true;
    } catch { /* missing or ACL doesn't expose file.stat */ }
  }
  return false;
}

export async function probeCapabilities(): Promise<Capabilities> {
  let objects: Record<string, Record<string, unknown>>;
  try {
    objects = await listObjects('*');
  } catch {
    objects = {};
  }

  const keys = Object.keys(objects);
  const has = (name: string) => keys.includes(name);
  const hasHostapd = keys.some((k) => k.startsWith('hostapd.'));

  const [hasApk, wg, traceroute, nslookup, dmesg, ping, etherwake] = await Promise.all([
    statExists(['/usr/bin/apk']),
    statExists(['/usr/bin/wg']),
    statExists(['/usr/bin/traceroute', '/bin/traceroute']),
    statExists(['/usr/bin/nslookup']),
    statExists(['/bin/dmesg']),
    statExists(['/bin/ping']),
    statExists(['/usr/bin/etherwake', '/usr/bin/ether-wake'])
  ]);

  const caps: Capabilities = {
    probed: true,
    objects,
    hasIwinfo: has('iwinfo'),
    hasLuciRpc: has('luci-rpc'),
    hasLuci: has('luci'),
    hasRc: has('rc'),
    hasRpcSys: has('rpc-sys'),
    hasMesh: has('flux.mesh'),
    hasMonitor: has('flux.monitor'),
    hasMwan3: has('mwan3'),
    hasHostapd,
    pm: hasApk ? 'apk' : null,
    bins: { wg, traceroute, nslookup, dmesg, ping, etherwake }
  };

  capabilities.set(caps);
  return caps;
}

export function hasUbusMethod(caps: Capabilities, obj: string, method: string): boolean {
  const sig = caps.objects[obj];
  return !!sig && typeof sig === 'object' && method in sig;
}
