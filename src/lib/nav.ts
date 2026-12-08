export interface NavItem {
  id: string;
  label: string;
  icon: string;
  soon?: boolean;
  matches?: string[];
}
export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const nav: NavGroup[] = [
  {
    label: 'Home',
    items: [
      { id: 'map', label: 'Overview', icon: 'i-map', matches: ['map', 'wizard'] },
      { id: 'devices', label: 'Devices', icon: 'i-clients', matches: ['devices'] }
    ]
  },
  {
    label: 'Network',
    items: [
      { id: 'hub-wifi', label: 'Wi-Fi & Mesh', icon: 'i-wifi', matches: ['hub-wifi', 'wireless', 'guest', 'iot', 'channels', 'extend', 'apmode', 'mesh'] },
      { id: 'hub-wan', label: 'Internet (WAN)', icon: 'i-wan', matches: ['hub-wan', 'wan', 'dualwan', 'ddns', 'ipv6'] },
      { id: 'lan', label: 'Local Network', icon: 'i-lan', matches: ['lan'] },
      { id: 'segments', label: 'Network Segments', icon: 'i-lan', matches: ['segments'] },
      { id: 'hub-traffic', label: 'Traffic & QoS', icon: 'i-qos', matches: ['hub-traffic', 'traffic', 'usage', 'qos'] },
      { id: 'hub-security', label: 'Security & Firewall', icon: 'i-shield', matches: ['hub-security', 'aiprotect', 'parental', 'portfwd', 'dmz', 'upnp', 'firewall'] },
      { id: 'hub-vpn', label: 'VPN', icon: 'i-vpn', matches: ['hub-vpn', 'vpn', 'tailscale'] }
    ]
  },
  {
    label: 'System',
    items: [
      { id: 'hub-storage', label: 'Storage & Services', icon: 'i-services', matches: ['hub-storage', 'usb', 'services'] },
      { id: 'hub-diag', label: 'Diagnostics & Logs', icon: 'i-diag', matches: ['hub-diag', 'doctor', 'diag', 'log'] },
      { id: 'hub-system', label: 'System & Admin', icon: 'i-admin', matches: ['hub-system', 'firmware', 'software', 'admin', 'leds', 'wizard'] }
    ]
  }
];

export interface HubTab { id: string; label: string; }

export const HUBS: Record<string, { title: string; tabs: HubTab[] }> = {
  'hub-wifi': {
    title: 'Wi-Fi & Mesh',
    tabs: [
      { id: 'wireless', label: 'Main Wi-Fi' },
      { id: 'guest', label: 'Guest Wi-Fi' },
      { id: 'iot', label: 'IoT Wi-Fi' },
      { id: 'channels', label: 'Channel Scanner' },
      { id: 'apmode', label: 'Access Point Mode' },
      { id: 'extend', label: 'Extend Wi-Fi' },
      { id: 'mesh', label: 'Mesh Wi-Fi' }
    ]
  },
  'hub-wan': {
    title: 'Internet (WAN)',
    tabs: [
      { id: 'wan', label: 'Connection & VLAN' },
      { id: 'dualwan', label: 'Dual WAN' },
      { id: 'ddns', label: 'Dynamic DNS' },
      { id: 'ipv6', label: 'IPv6' }
    ]
  },
  'hub-traffic': {
    title: 'Traffic & QoS',
    tabs: [
      { id: 'traffic', label: 'Live Monitor' },
      { id: 'usage', label: 'Usage History' },
      { id: 'qos', label: 'Smart Queue (QoS)' }
    ]
  },
  'hub-security': {
    title: 'Security & Firewall',
    tabs: [
      { id: 'aiprotect', label: 'Protection & Adblock' },
      { id: 'parental', label: 'Parental Controls' },
      { id: 'portfwd', label: 'Port Forwarding' },
      { id: 'dmz', label: 'DMZ' },
      { id: 'upnp', label: 'UPnP' },
      { id: 'firewall', label: 'Firewall & Offload' }
    ]
  },
  'hub-vpn': {
    title: 'VPN',
    tabs: [
      { id: 'vpn', label: 'WireGuard & OpenVPN' },
      { id: 'tailscale', label: 'Tailscale' }
    ]
  },
  'hub-storage': {
    title: 'Storage & Services',
    tabs: [
      { id: 'usb', label: 'USB Storage' },
      { id: 'services', label: 'Services & Cron' }
    ]
  },
  'hub-diag': {
    title: 'Diagnostics & Logs',
    tabs: [
      { id: 'doctor', label: 'Network Doctor' },
      { id: 'diag', label: 'Diagnostics' },
      { id: 'log', label: 'System Log' }
    ]
  },
  'hub-system': {
    title: 'System & Admin',
    tabs: [
      { id: 'firmware', label: 'Firmware & Backup' },
      { id: 'software', label: 'Software' },
      { id: 'admin', label: 'Administration' },
      { id: 'leds', label: 'LED Config' },
      { id: 'wizard', label: 'Setup Wizard' }
    ]
  }
};

export const QUICK_PAGES: { id: string; label: string; icon: string; cat: string }[] = [
  { id: 'map', label: 'Overview / Network Map', icon: 'i-map', cat: 'Home' },
  { id: 'wizard', label: 'Guided Setup Wizard', icon: 'i-check', cat: 'Home' },
  { id: 'devices', label: 'Devices', icon: 'i-clients', cat: 'Home' },
  { id: 'wireless', label: 'Wireless (Wi-Fi)', icon: 'i-wifi', cat: 'Wi-Fi' },
  { id: 'guest', label: 'Guest Wi-Fi', icon: 'i-guest', cat: 'Wi-Fi' },
  { id: 'iot', label: 'IoT Wi-Fi', icon: 'i-wifi', cat: 'Wi-Fi' },
  { id: 'channels', label: 'Wi-Fi Channel Scanner', icon: 'i-wifi', cat: 'Wi-Fi' },
  { id: 'apmode', label: 'Access Point Mode (Wired / Wireless)', icon: 'i-wifi', cat: 'Wi-Fi' },
  { id: 'extend', label: 'Extend Wi-Fi (Repeater)', icon: 'i-ext', cat: 'Wi-Fi' },
  { id: 'mesh', label: 'Mesh Wi-Fi', icon: 'i-ext', cat: 'Wi-Fi' },
  { id: 'wan', label: 'Internet (WAN)', icon: 'i-wan', cat: 'Internet' },
  { id: 'dualwan', label: 'Dual WAN', icon: 'i-wan', cat: 'Internet' },
  { id: 'ddns', label: 'Dynamic DNS', icon: 'i-wan', cat: 'Internet' },
  { id: 'ipv6', label: 'IPv6', icon: 'i-ipv6', cat: 'Internet' },
  { id: 'lan', label: 'LAN, DHCP, DNS & VLANs', icon: 'i-lan', cat: 'Network' },
  { id: 'segments', label: 'Network Segments (VLANs & Wi-Fi)', icon: 'i-lan', cat: 'Network' },
  { id: 'traffic', label: 'Traffic Monitor', icon: 'i-qos', cat: 'Traffic' },
  { id: 'usage', label: 'Usage History', icon: 'i-qos', cat: 'Traffic' },
  { id: 'qos', label: 'QoS (Smart Queue)', icon: 'i-qos', cat: 'Traffic' },
  { id: 'aiprotect', label: 'Network Protection (Adblock)', icon: 'i-shield', cat: 'Security' },
  { id: 'parental', label: 'Parental Controls', icon: 'i-kids', cat: 'Security' },
  { id: 'portfwd', label: 'Port Forwarding', icon: 'i-port', cat: 'Security' },
  { id: 'dmz', label: 'DMZ', icon: 'i-port', cat: 'Security' },
  { id: 'upnp', label: 'UPnP', icon: 'i-port', cat: 'Security' },
  { id: 'firewall', label: 'Firewall & Flow Offload', icon: 'i-fire', cat: 'Security' },
  { id: 'vpn', label: 'VPN (WireGuard & OpenVPN)', icon: 'i-vpn', cat: 'VPN' },
  { id: 'tailscale', label: 'Tailscale', icon: 'i-vpn', cat: 'VPN' },
  { id: 'usb', label: 'USB Storage & Sharing', icon: 'i-pkg', cat: 'Storage' },
  { id: 'services', label: 'Startup Services & Cron', icon: 'i-services', cat: 'Storage' },
  { id: 'doctor', label: 'Network Doctor', icon: 'i-shield', cat: 'System' },
  { id: 'diag', label: 'Diagnostics (Ping / Traceroute / DNS)', icon: 'i-diag', cat: 'System' },
  { id: 'firmware', label: 'Firmware, Backup & Reset', icon: 'i-power', cat: 'System' },
  { id: 'software', label: 'Software & Packages', icon: 'i-pkg', cat: 'System' },
  { id: 'admin', label: 'Administration (Clock / SSH / Reboot)', icon: 'i-admin', cat: 'System' },
  { id: 'leds', label: 'LED Configuration (Night Mode / Triggers)', icon: 'i-admin', cat: 'System' },
  { id: 'log', label: 'System & Kernel Logs', icon: 'i-log', cat: 'System' }
];

export const titles: Record<string, string> = Object.fromEntries(
  QUICK_PAGES.map((p) => [p.id, p.label])
);

const TAB_TO_HUB: Record<string, string> = Object.fromEntries(
  Object.entries(HUBS).flatMap(([hubId, h]) => h.tabs.map((t) => [t.id, hubId]))
);

/** Resolve a bare Hub tab route (e.g. "wireless") to its parent Hub route ("hub-wifi", "wireless"). */
export function resolveRoute(id: string, tab = ''): { id: string; tab: string } {
  if (!tab && id in TAB_TO_HUB) {
    return { id: TAB_TO_HUB[id], tab: id };
  }
  return { id, tab };
}
