// Which Guest and IoT networks the Gateway shares with its access points (read only: loaded with the first page).
// Switching it on and off: netShare.ts.
import { macFilterOf } from './meshCrypto';
import { optStr, type UciSection } from './schemas';
import { asStringArray } from './uciRead';

export const SHARE_IDS = ['guest', 'iot'] as const;
export type ShareId = (typeof SHARE_IDS)[number];
export type Uci = Record<string, UciSection>;

const LANE = 'flux_share_';

export const laneSection = (id: ShareId) => `${LANE}${id}`;
/** VLAN Mode only: the lane as a tagged member of the LAN ports. */
export const laneTagSection = (id: string) => `${LANE}${id}_tag`;
export const isLaneSection = (section: string) => section.startsWith(LANE);
export const isShared = (net: Uci, id: ShareId) => net[laneSection(id)]?.['.type'] === 'device';

/** VLAN numbers of the lanes: no segment may take them. */
export const laneVids = (net: Uci): number[] =>
  SHARE_IDS.flatMap((id) => (isShared(net, id) ? [Number(net[laneSection(id)]?.vid)] : []));

export interface SharedNet {
  id: ShareId;
  vid: number;
  gw: string;
  /** Address of the Gateway in this network: with device isolation nothing else may speak on the lane. */
  mac: string;
  isolate: boolean;
  ssids: Record<string, unknown>[];
}

export const on = (v: unknown) => v === '1' || v === 1 || v === true;
export const isOpen = (enc: string) => enc === 'none' || enc === 'owe';
export const wifiOf = (wifi: Uci, id: ShareId) =>
  Object.entries(wifi).filter(
    ([, s]) => s['.type'] === 'wifi-iface' && (optStr(s.mode) || 'ap') === 'ap' && asStringArray(s.network).includes(id)
  );
export const bridgeOf = (net: Uci, name: string) =>
  Object.entries(net).find(([, s]) => s['.type'] === 'device' && s.type === 'bridge' && optStr(s.name) === name);

/** What the access points get. A network whose Wi-Fi is off stays in the list without names, so its lane stays. */
export function sharedNets(net: Uci, wifi: Uci, bandOf: Record<string, string>, radiosOff: Set<string>): SharedNet[] {
  const out: SharedNet[] = [];
  for (const id of SHARE_IDS) {
    if (!isShared(net, id) || !net[id]) continue;
    const gw = (asStringArray(net[id].ipaddr)[0] ?? '').split('/')[0] ?? '';
    const mac = optStr(bridgeOf(net, optStr(net[id].device))?.[1].macaddr).toLowerCase();
    const live = wifiOf(wifi, id).filter(([, s]) => !on(s.disabled) && !radiosOff.has(optStr(s.device)));
    out.push({
      id,
      vid: Number(net[laneSection(id)]?.vid),
      gw,
      mac,
      isolate: wifiOf(wifi, id).every(([, s]) => on(s.isolate)),
      ssids: live.map(([, s]) => {
        const enc = optStr(s.encryption) || 'none';
        return {
          band: bandOf[optStr(s.device)] ?? '',
          ssid: optStr(s.ssid),
          enc,
          key: isOpen(enc) ? '' : optStr(s.key),
          hidden: on(s.hidden),
          roaming: on(s.ieee80211r) && !isOpen(enc),
          ...(optStr(s.mobility_domain) ? { mdomain: optStr(s.mobility_domain).toLowerCase() } : {}),
          ...(optStr(s.ieee80211w) ? { pmf: optStr(s.ieee80211w) } : {}),
          ...macFilterOf(s)
        };
      })
    });
  }
  return out;
}
