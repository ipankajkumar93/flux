// Wireless screen (src/screens/Wireless.svelte) pure helpers: shared SSIDs, per-band checks before
// apply, uplink warning, MAC filter input. Backend calls stay in lib/wireless.ts.
import { isMac } from './validate';
import { tr } from './i18n';
import { ssidProblem, type WifiRadio, type WifiSsid } from './wireless';

/** SSIDs present on every radio (only with two or more radios), in the first radio's order. */
export function getSharedSsids(list: WifiRadio[]): WifiSsid[] {
  if (list.length < 2) return [];
  const seen = new Set<string>();
  const out: WifiSsid[] = [];
  for (const candidate of list[0]?.ssids ?? []) {
    if (!candidate.ssid || seen.has(candidate.ssid)) continue;
    if (list.every((rr) => rr.ssids.some((x) => x.ssid === candidate.ssid))) {
      seen.add(candidate.ssid);
      out.push(candidate);
    }
  }
  return out;
}

export interface BandNetwork {
  /** Index of the radio and of the network on it (the band tab and its network tab). */
  radio: number;
  ssid: number;
  name: string;
  band: string;
  encryption: string;
  off: boolean;
}

/** Networks this router broadcasts on some bands but not on all of them (those are getSharedSsids). */
export function bandOnlyNetworks(list: WifiRadio[]): BandNetwork[] {
  const shared = new Set(getSharedSsids(list).map((x) => x.ssid));
  return list.flatMap((r, radio) =>
    r.ssids.flatMap((x, ssid) =>
      x.ssid && x.mode === 'ap' && !shared.has(x.ssid)
        ? [{ radio, ssid, name: x.ssid, band: r.bandLabel, encryption: x.encryption, off: x.disabled || r.disabled }]
        : []
    )
  );
}

/** Bands that already broadcast this (trimmed) name. */
export function collidingBands(radios: WifiRadio[], name: string): string[] {
  return name ? radios.filter((rr) => rr.ssids.some((x) => x.ssid === name)).map((rr) => rr.bandLabel) : [];
}

const passwordOf = (s: Pick<WifiSsid, 'encryption' | 'key'>) =>
  s.encryption === 'none' || s.encryption === 'owe' ? '' : s.key;

/** The same name has another password on another band: devices fail when they change bands. '' when all agree. */
export function otherPasswordWarning(
  radios: WifiRadio[],
  radioId: string,
  s: Pick<WifiSsid, 'ssid' | 'encryption' | 'key'>
): string {
  const bands = radios
    .filter((r) => r.id !== radioId && r.ssids.some((x) => x.ssid === s.ssid && passwordOf(x) !== passwordOf(s)))
    .map((r) => r.bandLabel);
  if (!s.ssid || !bands.length) return '';
  return tr(
    'wirelessView.otherPassword',
    '"{ssid}" has another password on {bands}. Devices lose the connection when they change bands. Use the same password, or another name.',
    { ssid: s.ssid, bands: bands.join(', ') }
  );
}

/** What a band's changed networks mean for devices: another password elsewhere, joining again, a missing allow-list entry. */
export function ssidChangeWarnings(
  r: WifiRadio,
  orig: WifiRadio | undefined,
  radios: WifiRadio[],
  macs: Record<string, string[]>
): string[] {
  if (r.disabled) return [];
  const out: string[] = [];
  for (const s of r.ssids) {
    const was = orig?.ssids.find((x) => x.ifaceId === s.ifaceId);
    if (s.disabled || !was) continue;
    const connected = (s.ifname && macs[s.ifname]) || [];
    const access = s.ssid !== was.ssid || s.encryption !== was.encryption || passwordOf(s) !== passwordOf(was);
    if (access) {
      const other = otherPasswordWarning(radios, r.id, s);
      if (other) out.push(other);
      if (connected.length)
        out.push(
          tr(
            'wirelessView.joinAgain',
            'Devices on "{ssid}" must join again with the new name or password. Connected now: {n}.',
            { ssid: was.ssid, n: connected.length }
          )
        );
    }
    const newList = s.macfilter !== was.macfilter || s.maclist.join() !== was.maclist.join();
    if (s.macfilter === 'allow' && newList) {
      const listed = new Set(s.maclist.map((m) => m.toUpperCase()));
      const missing = connected.filter((m) => !listed.has(m)).length;
      if (missing)
        out.push(
          tr(
            'wirelessView.notOnList',
            'Connected devices that are not on the allow list of "{ssid}": {n}. They lose this Wi-Fi. Check that your own device is on the list.',
            { ssid: s.ssid, n: missing }
          )
        );
    }
  }
  return out;
}

/** A new country can forbid a fixed channel; that band then stays off. Channels 1 to 11 are allowed everywhere. */
export function countryChannelWarnings(r: WifiRadio, orig: WifiRadio | undefined, radios: WifiRadio[]): string[] {
  const country = r.country.trim().toUpperCase();
  if (!orig || !country || country === orig.country.trim().toUpperCase()) return [];
  const all = [r, ...radios.filter((x) => x.id !== r.id)];
  return all.flatMap((x) =>
    x.disabled || !/^\d+$/.test(x.channel) || (x.band === '24' && Number(x.channel) <= 11)
      ? []
      : [
          tr(
            'wirelessView.countryChannel',
            '{band} is set to channel {channel}, which may not be allowed in {country}: that Wi-Fi would stay off. Channel "auto" always works.',
            { band: x.bandLabel, channel: x.channel, country }
          )
        ]
  );
}

/** First SSID problem on a band (compared with its saved state), or '' when every SSID is valid. */
export function bandSsidProblem(r: WifiRadio, orig: WifiRadio | undefined): string {
  for (const ap of r.ssids) {
    const origAp = orig?.ssids.find((x) => x.ifaceId === ap.ifaceId);
    const err = ssidProblem(ap, r.band, origAp);
    if (err) return err;
  }
  return '';
}

/** Transmit power must be empty (driver default) or whole dBm up to the radio's highest option (30 without a list). */
export function txpowerProblem(r: Pick<WifiRadio, 'txpower' | 'txpowerOptions'>): string {
  const tp = r.txpower.trim();
  const maxTp = r.txpowerOptions.at(-1)?.dbm ?? 30;
  if (tp && (!/^\d+$/.test(tp) || Number(tp) > maxTp))
    return `Transmit power must be 0–${maxTp} dBm (or Driver default)`;
  return '';
}

/** Per-SSID input for the management-path risk check (lib/mgmtGuard.ts assessWirelessRisk). */
export function riskSsids(r: WifiRadio, orig: WifiRadio | undefined, counts: Record<string, number>) {
  return r.ssids.map((ap) => {
    const origAp = orig?.ssids.find((x) => x.ifaceId === ap.ifaceId);
    return {
      ssid: ap.ssid,
      network: ap.network,
      disabled: ap.disabled,
      prevDisabled: Boolean(origAp?.disabled),
      ...(ap.ifname && counts[ap.ifname] !== undefined ? { connectedClients: counts[ap.ifname]! } : {})
    };
  });
}

/**
 * A Wi-Fi client uplink (e.g. the Gateway's internet over Wi-Fi) shares the radio: any change that
 * reloads that radio briefly disconnects it. '' when no shown radio carries an uplink.
 */
export function uplinkWarning(radios: WifiRadio[], current: WifiRadio | undefined, allBands: boolean): string {
  const uplinkRadios = allBands ? radios.filter((x) => x.uplinks?.length) : current?.uplinks?.length ? [current] : [];
  if (!uplinkRadios.length) return '';
  const which = uplinkRadios.map((x) => `${x.bandLabel} (Wi-Fi uplink "${x.uplinks.join('", "')}")`).join(' and ');
  const where = uplinkRadios.length > 1 || allBands ? 'these bands' : 'this band';
  return `Your internet connection also uses ${which}. Saving changes on ${where} restarts the radio and drops the internet for a few seconds.`;
}

/** Add MACs typed as a comma / space / semicolon list (upper-cased, no duplicates); `bad` is the first invalid one. */
export function addMacs(list: string[], input: string): { list: string[]; bad: string } {
  const parts = input
    .trim()
    .split(/[\s,;]+/)
    .map((x) => x.toUpperCase())
    .filter(Boolean);
  const bad = parts.find((m) => !isMac(m)) ?? '';
  if (bad) return { list, bad };
  const next = [...list];
  for (const m of parts) if (!next.includes(m)) next.push(m);
  return { list: next, bad: '' };
}

/** Default security for a new SSID: 6 GHz requires WPA3. */
export const defaultNewEnc = (band: string | undefined) => (band === '6' ? 'sae' : 'sae-mixed');

/** An Adopted AP (agent, not monitor) takes Wi-Fi names, keys, security and country from the Gateway. */
export const isManagedByGateway = (meshSt: { role?: string; mode?: string } | null) =>
  Boolean(meshSt && meshSt.role === 'agent' && meshSt.mode !== 'monitor');

/** Where the Unified Wi-Fi view's settings live in LuCI. */
export const LUCI_ROWS_ALL = [
  {
    what: 'Add, rename, toggle, change security/password, or delete a shared SSID across radios',
    luci: 'Network → Wireless → [Each Radio] → [SSID] → Edit',
    config: '/etc/config/wireless (wifi-iface)'
  }
];

/** Where one band's settings live in LuCI. */
export const LUCI_ROWS_BAND = [
  {
    what: 'Add, rename, toggle, change security/password, or delete this SSID (hidden SSID, 802.11r, WMM, client isolation & MAC filter)',
    luci: 'Network → Wireless → [Selected Radio] → [SSID] → Edit',
    config: '/etc/config/wireless (wifi-iface)'
  },
  {
    what: 'Radio enable/disable, channel, channel width, transmit power & country code',
    luci: 'Network → Wireless → [Selected Radio] → Edit → General Setup / Advanced Settings',
    config: '/etc/config/wireless (wifi-device)'
  }
];

/** A main (LAN) network this router broadcasts, as the Adopted-AP Wi-Fi profile counts it (meshSync collect). */
const isBroadcastMain = (r: WifiRadio, s: WifiSsid) =>
  !r.disabled && !s.disabled && (s.mode || 'ap') === 'ap' && s.ssid.trim() !== '' && (s.network || 'lan').split(/\s+/).includes('lan');

/**
 * U-MESH-EMPTY: true when deleting the networks `removing` picks leaves this router broadcasting no main
 * network while it broadcasts one now. On a Gateway, Adopted APs then remove their main Wi-Fi too.
 */
export function deletesLastMainNetwork(radios: WifiRadio[], removing: (s: WifiSsid) => boolean): boolean {
  let before = 0;
  let after = 0;
  for (const r of radios) {
    for (const s of r.ssids) {
      if (!isBroadcastMain(r, s)) continue;
      before++;
      if (!removing(s)) after++;
    }
  }
  return before > 0 && after === 0;
}
