// Beacon detail page (components/ApDetailPage.svelte): its tabs, and where each tab's settings live in LuCI.

export type DetailTab =
  'overview' | 'clients' | 'wi-fi' | 'lan-wan' | 'firewall' | 'vpn' | 'admin' | 'software' | 'logs-clock';

/** Tabs only a Monitored AP has (an Adopted AP's LAN/WAN, firewall and VPN follow the Gateway). */
export const MONITORED_ONLY_TABS: readonly DetailTab[] = ['lan-wan', 'firewall', 'vpn'];

/** The tab to show for a beacon in this mode: a Monitored-only tab falls back to Overview on an Adopted AP. */
export function tabForMode(tab: DetailTab, isMonitored: boolean): DetailTab {
  return !isMonitored && MONITORED_ONLY_TABS.includes(tab) ? 'overview' : tab;
}

// Where each Manage tab's settings live in LuCI on the BEACON (OpenWrt 25.12 menus, verified on 25.12.6).
export const AP_TAB_LUCI: Record<DetailTab, { what: string; luci: string; config?: string }[]> = {
  overview: [{ what: 'Router status, interfaces & memory', luci: 'Status → Overview' }],
  clients: [
    { what: 'Wi-Fi clients & DHCP leases', luci: 'Status → Overview → Associated Stations / Active DHCPv4 Leases' },
    { what: 'Static IP reservations', luci: 'Network → DHCP → Leases', config: '/etc/config/dhcp' }
  ],
  'wi-fi': [
    {
      what: 'Radios, channels, width & power',
      luci: 'Network → Wireless → [Radio] → Edit → General Setup / Advanced Settings',
      config: '/etc/config/wireless'
    },
    {
      what: 'SSIDs, security & roaming (802.11r/k/v)',
      luci: 'Network → Wireless → [Radio] → [SSID] → Edit → Wireless Security / WLAN roaming',
      config: '/etc/config/wireless'
    }
  ],
  'lan-wan': [
    {
      what: 'LAN / WAN interfaces & bridge',
      luci: 'Network → Interfaces (Devices tab for br-lan)',
      config: '/etc/config/network'
    },
    {
      what: 'DHCP server on the LAN',
      luci: 'Network → Interfaces → lan → Edit → DHCP Server',
      config: '/etc/config/dhcp'
    }
  ],
  firewall: [
    {
      what: 'Zones, port forwards & traffic rules',
      luci: 'Network → Firewall → General Settings / Port Forwards / Traffic Rules',
      config: '/etc/config/firewall'
    }
  ],
  vpn: [
    {
      what: 'WireGuard interfaces & OpenVPN',
      luci: 'Network → Interfaces → [WireGuard iface] · VPN → OpenVPN',
      config: '/etc/config/network · /etc/config/openvpn'
    }
  ],
  software: [{ what: 'Installed packages', luci: 'System → Software' }],
  admin: [
    { what: 'Hostname & time zone', luci: 'System → System → General Settings', config: '/etc/config/system' },
    { what: 'Login password', luci: 'System → Administration → Router Password' }
  ],
  'logs-clock': [
    { what: 'System & kernel log', luci: 'Status → System Log → System Log / Kernel Log' },
    { what: 'Clock & NTP', luci: 'System → System → Time Synchronization', config: '/etc/config/system' }
  ]
};
