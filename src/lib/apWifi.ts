// Checks shared by the beacon Wi-Fi panels (components/apDetail/*): pure, so they are unit-tested.
import { isSsidValid } from './validate';
import { keyProblem, type WifiRadio, type WifiSsid, type WBand } from './wireless';

/** Why an SSID and its key cannot be saved, or '' when both are fine. `label` names the network kind in the message. */
export function ssidProblem(ssid: string, encryption: string, key: string, band: WBand, label = 'SSID'): string {
  if (!isSsidValid(ssid)) return `${label} must be 1–32 bytes`;
  return keyProblem(encryption, key, band, false);
}

/** The first problem among a radio's SSIDs, or '' when every one can be saved. */
export function radioSsidsProblem(radio: WifiRadio): string {
  for (const s of radio.ssids) {
    const bad = ssidProblem(s.ssid, s.encryption, s.key, radio.band);
    if (bad) return bad;
  }
  return '';
}

/** True when the radio differs from its loaded copy (`orig` is the JSON saved at load time). */
export function radioDirty(radio: WifiRadio, orig: string | undefined): boolean {
  return Boolean(orig) && JSON.stringify(radio) !== orig;
}

/** SSIDs (from the first radio) that every radio carries, each name once; none with fewer than two radios. */
export function ssidsOnEveryRadio(radios: WifiRadio[]): WifiSsid[] {
  if (radios.length < 2) return [];
  const seen = new Set<string>();
  const out: WifiSsid[] = [];
  for (const candidate of radios[0]?.ssids ?? []) {
    if (!candidate.ssid || seen.has(candidate.ssid)) continue;
    if (radios.every((r) => r.ssids.some((x) => x.ssid === candidate.ssid))) {
      seen.add(candidate.ssid);
      out.push(candidate);
    }
  }
  return out;
}
