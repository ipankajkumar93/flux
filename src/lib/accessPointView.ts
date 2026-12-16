// Access Point page helpers (U-R5o): form values from the router's mode, the static-address check, the
// address the browser moves to, and the LuCI map rows per card.
import type { ApState } from './apMode';
import { AP_SUGGESTED_IP, OPENWRT_LAN_IP } from './defaults';
import { isIpv4, isIpv6, isNetmask } from './validate';

export type ApCard = 'router' | 'wired' | 'wireless';
export type WirelessType = 'wds' | 'repeater';

/** LAN settings shared by the Wired AP and WDS bridge forms. */
export interface ApLanForm {
  lanProto: 'static' | 'dhcp';
  lanIp: string;
  lanNetmask: string;
  lanGateway: string;
  lanDns: string;
  includeWanPort: boolean;
  disableServices: boolean;
}

export const wiredSnapshot = (f: ApLanForm): string =>
  JSON.stringify({
    lanProto: f.lanProto,
    lanIp: f.lanIp,
    lanNetmask: f.lanNetmask,
    lanGateway: f.lanGateway,
    lanDns: f.lanDns,
    includeWanPort: f.includeWanPort,
    disableServices: f.disableServices
  });

/** A free-looking address next to the Gateway (.2, or .3 when the Gateway itself is .2). */
export function suggestApIp(routerIp: string): string {
  const p = routerIp.split('.');
  if (p.length === 4) {
    p[3] = p[3] === '2' ? '3' : '2';
    return p.join('.');
  }
  return AP_SUGGESTED_IP;
}

export const isWirelessMode = (m: ApState['currentMode']): boolean => m === 'wireless_wds' || m === 'wireless_repeater';

export function cardForMode(m: ApState['currentMode']): ApCard {
  if (m === 'router') return 'router';
  return m === 'wired_ap' ? 'wired' : 'wireless';
}

/** The AP form as the router is now; on a Gateway, a suggested AP address on its own subnet. */
export function apFormFromState(s: ApState): ApLanForm {
  const router = s.currentMode === 'router';
  const lanGateway = s.lanGateway || (router ? s.lanIp : OPENWRT_LAN_IP);
  return {
    lanProto: s.lanProto,
    lanIp: router ? suggestApIp(s.lanIp) : s.lanIp,
    lanNetmask: s.lanNetmask,
    lanGateway,
    lanDns: s.lanDns || lanGateway,
    includeWanPort: s.canBridgeWanPort ? (router ? true : s.wanInLanBridge) : false,
    disableServices: !s.firewallEnabled || !s.odhcpdEnabled || router
  };
}

export function validateStaticLan(f: ApLanForm): string {
  if (f.lanProto !== 'static') return '';
  if (!isIpv4(f.lanIp)) return 'Enter a valid IPv4 address for this Access Point (e.g. 192.168.1.2).';
  if (!isNetmask(f.lanNetmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0).';
  if (f.lanGateway.trim() && !isIpv4(f.lanGateway)) return 'Gateway address must be a valid IPv4 address.';
  const badDns = f.lanDns
    .trim()
    .split(/[\s,;]+/)
    .filter(Boolean)
    .find((d) => !isIpv4(d) && !isIpv6(d));
  if (badDns) return `"${badDns}" is not a valid DNS IP.`;
  return '';
}

/** The address the browser must move to after apply, if the fixed address changes. */
export function apNewIp(lanProto: 'static' | 'dhcp', lanIp: string, currentIp: string): string | undefined {
  return lanProto === 'static' && lanIp.trim() !== currentIp ? lanIp.trim() : undefined;
}

export const signalBars = (n: number): boolean[] => [1, 2, 3, 4].map((i) => i <= n);

export function apLuciRows(card: ApCard, wirelessType: WirelessType): { what: string; luci: string; config: string }[] {
  if (card === 'wired') {
    return [
      {
        what: 'LAN IP mode (DHCP / Static), gateway, DNS & WAN port bridged into br-lan',
        luci: 'Network → Interfaces → lan & Devices → br-lan → Configure',
        config: '/etc/config/network'
      },
      {
        what: 'LAN DHCP server disabled & firewall/odhcpd initscripts toggled for AP mode',
        luci: 'Network → Interfaces → lan → DHCP Server & System → Startup',
        config: '/etc/config/dhcp · /etc/init.d/*'
      }
    ];
  }
  if (card === 'wireless') {
    return [
      {
        what:
          wirelessType === 'wds'
            ? 'WDS uplink client (STA) & AP bridge interface'
            : 'Wireless repeater STA client & local AP SSIDs',
        luci: 'Network → Wireless → [Radio] → [Interface] → Edit',
        config: '/etc/config/wireless'
      },
      {
        what: 'Bridge/wwan interfaces & DHCP/relay settings',
        luci: 'Network → Interfaces → lan / wwan',
        config: '/etc/config/network · /etc/config/dhcp'
      }
    ];
  }
  return [
    {
      what: 'Restore LAN static IP/DHCP, separate WAN/WAN6 ports & unbridge WAN from br-lan',
      luci: 'Network → Interfaces → lan / wan / wan6',
      config: '/etc/config/network · /etc/config/dhcp'
    },
    {
      what: 'Re-enable firewall & odhcpd services',
      luci: 'System → Startup & Network → Firewall',
      config: '/etc/init.d/*'
    }
  ];
}
