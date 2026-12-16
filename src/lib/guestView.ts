// Guest Wi-Fi page helpers (U-R5ab): dirty tracking, the per-band apply check, labels and the LuCI map rows.
import type { GuestNet } from './guest';
import { isSsidValid } from './validate';
import { keyProblem } from './wireless';

export const guestNetDirty = (g: GuestNet, orig: GuestNet | undefined): boolean =>
  Boolean(orig) && JSON.stringify(g) !== JSON.stringify(orig);

/** The key needs checking when it changed or the band was open (none / OWE) before. */
export const guestKeyDirty = (g: GuestNet, orig: GuestNet | undefined): boolean =>
  !orig || g.key !== orig.key || orig.encryption === 'none' || orig.encryption === 'owe';

/** Why this band cannot be applied, or '' when it can. */
export function guestWifiProblem(g: GuestNet, orig: GuestNet | undefined): string {
  if (!isSsidValid(g.ssid)) return 'Guest Wi-Fi name must be 1–32 bytes';
  return keyProblem(g.encryption, g.key, g.band, guestKeyDirty(g, orig));
}

export const guestRemoveLabel = (removeAll: boolean, ssidsRemoved: number): string =>
  removeAll ? 'Removed guest network' : `Removed ${ssidsRemoved} guest Wi-Fi name${ssidsRemoved === 1 ? '' : 's'}`;

export const guestActiveChip = (enabled: number, total: number): string =>
  enabled === 0 ? 'Off' : `${enabled}/${total} active`;

export const guestLuciRows = (subnetIp: string): { what: string; luci: string; config: string }[] => [
  {
    what: 'Create, toggle, rename, or set password/security/isolation on guest Wi-Fi SSIDs',
    luci: 'Network → Wireless → [Radio] → [Guest SSID] → Edit',
    config: '/etc/config/wireless'
  },
  {
    what: `Guest bridge (br-guest), subnet (${subnetIp}/24) & DHCP pool`,
    luci: 'Network → Interfaces → guest / Devices → br-guest',
    config: '/etc/config/network · /etc/config/dhcp'
  },
  {
    what: 'Guest isolation & WAN-only forwarding rule',
    luci: 'Network → Firewall → General Settings (Zones: guest) & Traffic Rules',
    config: '/etc/config/firewall'
  }
];
