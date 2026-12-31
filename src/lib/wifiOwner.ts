// Which page a Wi-Fi network belongs to (user, 2026-12-30): every page lists only its own networks.
import { isRouterLink } from './routerLinks';
import type { WifiRadio, WifiSsid } from './wireless';

export type WifiOwner = 'main' | 'guest' | 'iot' | 'segment' | 'link';

/**
 * By the network it is attached to, never by its name (C-32). `flux_net_*`: the Gateway's networks on an access point.
 * A network that no other page knows (made in LuCI) stays with the main Wi-Fi, so none is ever out of sight.
 */
export function wifiOwner(s: Pick<WifiSsid, 'network' | 'ifaceId'>): WifiOwner {
  if (isRouterLink(s.ifaceId)) return 'link';
  const nets = (s.network || 'lan').split(/\s+/).filter(Boolean);
  if (nets.includes('lan')) return 'main';
  if (nets.some((n) => n.startsWith('guest') || n === 'flux_net_guest')) return 'guest';
  if (nets.some((n) => n === 'iot' || n.startsWith('iot_') || n === 'flux_net_iot')) return 'iot';
  return nets.some((n) => n.startsWith('seg_')) ? 'segment' : 'main';
}

export const isMainWifi = (s: Pick<WifiSsid, 'network' | 'ifaceId'>): boolean => wifiOwner(s) === 'main';

/** Positions in `radio.ssids` of the main networks: the tabs of a band. The others stay in the list, untouched by a save. */
export const mainPositions = (radio: Pick<WifiRadio, 'ssids'> | undefined): number[] =>
  (radio?.ssids ?? []).flatMap((s, i) => (isMainWifi(s) ? [i] : []));

/** Main networks (from the first radio) that every radio carries, each name once; none with fewer than two radios. */
export function mainOnEveryRadio(radios: WifiRadio[]): WifiSsid[] {
  if (radios.length < 2) return [];
  const seen = new Set<string>();
  return (radios[0]?.ssids ?? []).filter((s) => {
    if (!s.ssid || !isMainWifi(s) || seen.has(s.ssid)) return false;
    seen.add(s.ssid);
    return radios.every((r) => r.ssids.some((x) => x.ssid === s.ssid && isMainWifi(x)));
  });
}

export interface OwnedNetwork {
  ssid: string;
  bands: { label: string; off: boolean }[];
  encryption: string;
  key: string;
  hidden: boolean;
}

/** The networks of one page, each name with its bands. */
export function ownedNetworks(radios: WifiRadio[], owner: WifiOwner): OwnedNetwork[] {
  const out: OwnedNetwork[] = [];
  for (const r of radios)
    for (const s of r.ssids) {
      if (!s.ssid || wifiOwner(s) !== owner) continue;
      const band = { label: r.bandLabel, off: s.disabled || r.disabled };
      const same = out.find((n) => n.ssid === s.ssid && n.encryption === s.encryption && n.key === s.key);
      if (same) same.bands.push(band);
      else out.push({ ssid: s.ssid, bands: [band], encryption: s.encryption, key: s.key, hidden: s.hidden });
    }
  return out;
}
