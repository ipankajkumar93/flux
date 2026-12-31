// The roaming code (802.11r mobility domain) of a Wi-Fi network: devices use fast roaming only between access points
// with the same one. It belongs to one network name. Without the option OpenWrt makes it from the name
// (/usr/share/ucode/wifi/ap.uc, 25.12.7), so every router and band agrees by itself, and Flux writes none.
// Older versions wrote one fixed code for every name; that is harmless while there is only one.
import { getUciConfig, type UciSection } from './schemas';
import { asStringArray } from './uciRead';
import type { UbusClient } from './ubus';

export const OLD_SHARED_CODE = '4f57';

const on = (v: unknown) => v === '1' || v === 1 || v === true;
const codeOf = (s: UciSection) => (typeof s.mobility_domain === 'string' ? s.mobility_domain.toLowerCase() : '');

/** Networks whose own code keeps them from roaming: another name has it too, or the same name has another one. */
export function roamCodeConflicts(wireless: Record<string, UciSection> | undefined): string[] {
  const aps = Object.entries(wireless ?? {}).filter(
    ([id, s]) =>
      s['.type'] === 'wifi-iface' &&
      !id.startsWith('flux_bh_') &&
      (s.mode === undefined || s.mode === 'ap') &&
      on(s.ieee80211r) &&
      !on(s.disabled) &&
      asStringArray(s.network ?? 'lan').some((n) => n === 'lan' || n === 'guest')
  );
  return aps
    .filter(
      ([, s]) =>
        codeOf(s) && aps.some(([, o]) => (o.ssid === s.ssid ? codeOf(o) !== codeOf(s) : codeOf(o) === codeOf(s)))
    )
    .map(([id]) => id);
}

/** At the end of a Wi-Fi change: takes the old shared code away where it is in the way. A code of the owner stays. */
export async function stageRoamCodes(client: UbusClient): Promise<void> {
  const wifi = await getUciConfig('wireless', client).catch(() => null);
  if (!wifi) return;
  for (const id of roamCodeConflicts(wifi))
    if (codeOf(wifi[id]!) === OLD_SHARED_CODE) await client.uciDelete('wireless', id, 'mobility_domain');
}
