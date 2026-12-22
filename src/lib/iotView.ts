// IoT Wi-Fi page helpers (U-R5p): dirty tracking, the per-band apply check and the LuCI map rows.
import type { IotNet, IotPolicy } from './iotModel';
import { isSsidValid } from './validate';
import { keyProblem } from './wireless';

export const iotNetDirty = (n: IotNet, orig: IotNet | undefined): boolean =>
  Boolean(orig) && JSON.stringify(n) !== JSON.stringify(orig);

/** The key needs checking when it changed or the band was open (none / OWE) before. */
export const iotKeyDirty = (n: IotNet, orig: IotNet | undefined): boolean =>
  !orig || n.key !== orig.key || orig.encryption === 'none' || orig.encryption === 'owe';

export const iotPolicyDirty = (hasNets: boolean, p: IotPolicy, orig: IotPolicy): boolean =>
  hasNets && (p.allowWan !== orig.allowWan || p.allowLanToIot !== orig.allowLanToIot);

/** Why this band cannot be applied, or '' when it can. */
export function iotWifiProblem(n: IotNet, orig: IotNet | undefined): string {
  if (!isSsidValid(n.ssid)) return 'IoT Wi-Fi name must be 1–32 bytes';
  return keyProblem(n.encryption, n.key, n.band, iotKeyDirty(n, orig));
}

export const iotRemoveLabel = (removeAll: boolean, ssidsRemoved: number): string =>
  removeAll ? 'Removed IoT network' : `Removed ${ssidsRemoved} IoT Wi-Fi name${ssidsRemoved === 1 ? '' : 's'}`;

export const iotLuciRows = (subnetIp: string): { what: string; luci: string; config: string }[] => [
  {
    what: 'Toggle 2.4 GHz / optional 5 GHz IoT SSIDs, security & client isolation',
    luci: 'Network → Wireless → [Radio] → [IoT SSID] → Edit',
    config: '/etc/config/wireless'
  },
  {
    what: `IoT bridge (br-iot), subnet (${subnetIp}/24) & DHCP pool`,
    luci: 'Network → Interfaces → iot / Devices → br-iot',
    config: '/etc/config/network · /etc/config/dhcp'
  },
  {
    what: 'IoT isolation, one-way LAN → IoT, and internet/local-only policy',
    luci: 'Network → Firewall → General Settings (Zones: iot) & Traffic Rules',
    config: '/etc/config/firewall'
  }
];
