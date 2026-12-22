// Setup Wizard step rules (U-R5w): per-step checks, band selection, summary texts, LuCI map rows.
import { hostnameProblem, isIpv4, isNetmask, isSsidValid, passwordProblem } from './validate';
import type { WanCfg } from './wan';
import { keyProblem, type WBand, type WifiRadio } from './wireless';

export const WIZARD_PASSWORD_MAX = 128;

/** A blank hostname keeps the default; a typed one must be valid. */
export const wizardHostProblem = (hostname: string): string => (hostname.trim() ? hostnameProblem(hostname) : '');

/** Blank keeps the current admin password; otherwise policy + confirmation. */
export function wizardPasswordProblem(pw: string, pw2: string): string {
  if (!pw) return '';
  const bad = passwordProblem(pw, { maxLen: WIZARD_PASSWORD_MAX, label: 'Admin password' });
  if (bad) return bad;
  return pw !== pw2 ? 'Passwords do not match' : '';
}

export function step1Problem(hostname: string, pw: string, pw2: string): string {
  return wizardHostProblem(hostname) || wizardPasswordProblem(pw, pw2);
}

export function step2Problem(wan: Pick<WanCfg, 'proto' | 'username' | 'ipaddr' | 'netmask' | 'gateway'>): string {
  if (wan.proto === 'pppoe' && !wan.username.trim()) return 'Enter PPPoE username';
  if (wan.proto === 'static' && (!isIpv4(wan.ipaddr) || !isNetmask(wan.netmask) || !isIpv4(wan.gateway))) {
    return 'Enter valid static IP, mask, and gateway';
  }
  return '';
}

/** No radios: nothing to check. Otherwise a band, a valid SSID and a key valid for the band scope. */
export function step3Problem(
  radioCount: number,
  selectedCount: number,
  ssid: string,
  enc: string,
  key: string,
  scope: WBand
): string {
  if (!radioCount) return '';
  if (!selectedCount) return 'Choose at least one Wi-Fi band';
  if (!isSsidValid(ssid)) return 'Wi-Fi name must be 1–32 bytes';
  return keyProblem(enc, key, scope);
}

/** One band: its own rules; several: the generic rules ('?'). */
export const bandScope = (selected: Pick<WifiRadio, 'band'>[]): WBand =>
  selected.length === 1 ? selected[0]!.band : '?'; // length === 1 checked

/** Picking 6 GHz alone forces WPA3-SAE (or OWE for an open network). */
export function encForSelection(selected: Pick<WifiRadio, 'band'>[], enc: string): string {
  if (selected.length === 1 && selected[0]!.band === '6' && enc !== 'sae' && enc !== 'owe') {
    return enc === 'none' ? 'owe' : 'sae';
  }
  return enc;
}

/** Toggle one radio, keeping the radio order. */
export function toggledBandIds(radios: Pick<WifiRadio, 'id'>[], selectedIds: string[], id: string): string[] {
  return selectedIds.includes(id)
    ? selectedIds.filter((x) => x !== id)
    : radios.filter((r) => selectedIds.includes(r.id) || r.id === id).map((r) => r.id);
}

export const bandsText = (rs: Pick<WifiRadio, 'bandLabel'>[]): string => rs.map((x) => x.bandLabel).join(' + ');

export function ssidHint(selected: Pick<WifiRadio, 'bandLabel'>[], radios: Pick<WifiRadio, 'bandLabel'>[]): string {
  return selected.length > 1
    ? `Applied across ${bandsText(selected)} for seamless roaming`
    : `Broadcast on ${selected[0]?.bandLabel || radios[0]?.bandLabel || 'Wi-Fi'}`;
}

/** Mixed bands incl. 6 GHz: 6 GHz silently upgrades the chosen security. */
export function sixGhzNote(has6: boolean, selectedCount: number, enc: string): string {
  if (!has6 || selectedCount <= 1) return '';
  if (enc === 'none') return '6 GHz will use OWE (open network) automatically.';
  if (enc !== 'sae' && enc !== 'owe') return '6 GHz will use WPA3-SAE automatically.';
  return '';
}

export function countryLabel(countries: { code: string; name: string }[], code: string): string {
  if (!code) return 'Driver default';
  const hit = countries.find((c) => c.code === code);
  return hit ? `${hit.code} — ${hit.name}` : code;
}

export const isOtherWanProto = (proto: string): boolean =>
  Boolean(proto) && !['dhcp', 'pppoe', 'static'].includes(proto);

export function wizardLuciRows(step: number) {
  if (step === 1)
    return [
      { what: 'Router hostname & time zone', luci: 'System → System', config: '/etc/config/system' },
      { what: 'Router admin (root) password', luci: 'System → Administration → Router Password' }
    ];
  if (step === 2)
    return [
      {
        what: 'WAN connection type (DHCP / PPPoE / Static IP)',
        luci: 'Network → Interfaces → wan → Edit',
        config: '/etc/config/network'
      }
    ];
  if (step === 3)
    return [
      {
        what: 'Primary Wi-Fi name (SSID), security mode & password across all radios',
        luci: 'Network → Wireless → [Each Radio] → [SSID] → Edit',
        config: '/etc/config/wireless'
      }
    ];
  return [
    { what: 'Hostname & timezone', luci: 'System → System', config: '/etc/config/system' },
    { what: 'Admin password', luci: 'System → Administration' },
    { what: 'WAN connection', luci: 'Network → Interfaces → wan', config: '/etc/config/network' },
    { what: 'Wi-Fi SSID & security', luci: 'Network → Wireless', config: '/etc/config/wireless' }
  ];
}
