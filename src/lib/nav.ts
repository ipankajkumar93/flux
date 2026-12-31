export type NavTone =
  | 'accent'
  | 'good'
  | 'warn'
  | 'crit'
  | 'violet'
  | 'cyan'
  | 'indigo'
  | 'teal'
  | 'sky'
  | 'orange'
  | 'fuchsia'
  | 'rose'
  | 'lime'
  | 'slate';

export interface NavItem {
  id: string;
  label: string;
  icon: string;
  tone?: NavTone;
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
      { id: 'overview', label: 'Overview', icon: 'i-dashboard', tone: 'accent', matches: ['overview', 'setup-wizard'] },
      { id: 'devices', label: 'Devices', icon: 'i-devices', tone: 'indigo', matches: ['devices'] }
    ]
  },
  {
    label: 'Network',
    items: [
      { id: 'wi-fi-mesh', label: 'Wi-Fi & Mesh', icon: 'i-wifi', tone: 'cyan', matches: ['wi-fi-mesh', 'main-wi-fi', 'wi-fi-schedule', 'guest-wi-fi', 'iot-wi-fi', 'channel-scanner', 'extend-wi-fi', 'operation-mode', 'mesh-wi-fi'] },
      { id: 'internet', label: 'Internet (WAN)', icon: 'i-wan', tone: 'good', matches: ['internet', 'connection-vlan', 'dual-wan', 'dynamic-dns', 'ipv6'] },
      { id: 'local-network', label: 'Local Network', icon: 'i-lan', tone: 'sky', matches: ['local-network'] },
      { id: 'network-segments', label: 'Network Segments', icon: 'i-segments', tone: 'violet', matches: ['network-segments'] },
      { id: 'traffic-performance', label: 'Traffic & Performance', icon: 'i-traffic', tone: 'teal', matches: ['traffic-performance', 'live-monitor', 'speed-uptime', 'usage-history', 'sqm', 'packet-steering'] },
      { id: 'security-firewall', label: 'Security & Firewall', icon: 'i-shield', tone: 'warn', matches: ['security-firewall', 'protection-adblock', 'parental-controls', 'port-forwarding', 'dmz', 'upnp', 'firewall-offload', 'access-map'] },
      { id: 'beacons', label: 'Beacons', icon: 'i-beacon', tone: 'orange', matches: ['beacons'] },
      { id: 'vpn', label: 'VPN', icon: 'i-vpn', tone: 'fuchsia', matches: ['vpn', 'wireguard-openvpn', 'tailscale'] }
    ]
  },
  {
    label: 'System',
    items: [
      { id: 'storage-services', label: 'Storage & Services', icon: 'i-services', tone: 'rose', matches: ['storage-services', 'usb-storage', 'services-tasks'] },
      { id: 'diagnostics-logs', label: 'Diagnostics & Logs', icon: 'i-diag', tone: 'lime', matches: ['diagnostics-logs', 'network-doctor', 'config-health', 'diagnostics', 'system-log'] },
      { id: 'system-admin', label: 'System & Admin', icon: 'i-admin', tone: 'slate', matches: ['system-admin', 'firmware-backup', 'software', 'administration', 'alerts', 'change-history', 'led-config', 'setup-wizard'] }
    ]
  }
];

export interface HubTab { id: string; label: string; }

export const HUBS: Record<string, { title: string; tabs: HubTab[] }> = {
  'wi-fi-mesh': {
    title: 'Wi-Fi & Mesh',
    tabs: [
      { id: 'main-wi-fi', label: 'Main Wi-Fi' },
      { id: 'guest-wi-fi', label: 'Guest Wi-Fi' },
      { id: 'iot-wi-fi', label: 'IoT Wi-Fi' },
      { id: 'wi-fi-schedule', label: 'Wi-Fi Schedule' },
      { id: 'channel-scanner', label: 'Channel Scanner' },
      { id: 'operation-mode', label: 'Operation Mode' },
      { id: 'extend-wi-fi', label: 'Extend Wi-Fi' },
      { id: 'mesh-wi-fi', label: 'Mesh Wi-Fi' }
    ]
  },
  internet: {
    title: 'Internet (WAN)',
    tabs: [
      { id: 'connection-vlan', label: 'Connection & VLAN' },
      { id: 'dual-wan', label: 'Dual WAN' },
      { id: 'dynamic-dns', label: 'Dynamic DNS' },
      { id: 'ipv6', label: 'IPv6' }
    ]
  },
  'traffic-performance': {
    title: 'Traffic & Performance',
    tabs: [
      { id: 'live-monitor', label: 'Live Monitor' },
      { id: 'speed-uptime', label: 'Speed & Uptime' },
      { id: 'usage-history', label: 'Usage History' },
      { id: 'sqm', label: 'SQM' },
      { id: 'packet-steering', label: 'Packet Steering' }
    ]
  },
  'security-firewall': {
    title: 'Security & Firewall',
    tabs: [
      { id: 'protection-adblock', label: 'Protection & Adblock' },
      { id: 'parental-controls', label: 'Parental Controls' },
      { id: 'port-forwarding', label: 'Port Forwarding' },
      { id: 'dmz', label: 'DMZ' },
      { id: 'upnp', label: 'UPnP' },
      { id: 'firewall-offload', label: 'Firewall & Offload' },
      { id: 'access-map', label: 'Access Map' }
    ]
  },
  vpn: {
    title: 'VPN',
    tabs: [
      { id: 'wireguard-openvpn', label: 'WireGuard & OpenVPN' },
      { id: 'tailscale', label: 'Tailscale' }
    ]
  },
  'storage-services': {
    title: 'Storage & Services',
    tabs: [
      { id: 'usb-storage', label: 'USB Storage' },
      { id: 'services-tasks', label: 'Services & Tasks' }
    ]
  },
  'diagnostics-logs': {
    title: 'Diagnostics & Logs',
    tabs: [
      { id: 'network-doctor', label: 'Network Doctor' },
      { id: 'config-health', label: 'Config Health' },
      { id: 'diagnostics', label: 'Diagnostics' },
      { id: 'system-log', label: 'System Log' }
    ]
  },
  'system-admin': {
    title: 'System & Admin',
    tabs: [
      { id: 'firmware-backup', label: 'Firmware & Backup' },
      { id: 'software', label: 'Software' },
      { id: 'administration', label: 'Administration' },
      { id: 'alerts', label: 'Alerts' },
      { id: 'change-history', label: 'Change History' },
      { id: 'led-config', label: 'LED Config' },
      { id: 'setup-wizard', label: 'Setup Wizard' }
    ]
  }
};

export interface QuickPage {
  id: string;
  label: string;
  pageTitle?: string;
  icon: string;
  cat: string;
}

export const QUICK_PAGES: QuickPage[] = [
  { id: 'overview', label: 'Overview (Network Map)', pageTitle: 'Network Map', icon: 'i-dashboard', cat: 'Home' },
  { id: 'setup-wizard', label: 'Setup Wizard', pageTitle: 'Setup Wizard', icon: 'i-wizard', cat: 'Home' },
  { id: 'devices', label: 'Devices', pageTitle: 'Connected & Known Devices', icon: 'i-devices', cat: 'Home' },
  { id: 'main-wi-fi', label: 'Main Wi-Fi (Wireless)', pageTitle: 'Main Wi-Fi', icon: 'i-wifi', cat: 'Wi-Fi' },
  { id: 'guest-wi-fi', label: 'Guest Wi-Fi', icon: 'i-guest', cat: 'Wi-Fi' },
  { id: 'iot-wi-fi', label: 'IoT Wi-Fi', icon: 'i-smart-home', cat: 'Wi-Fi' },
  { id: 'wi-fi-schedule', label: 'Wi-Fi Schedule', pageTitle: 'Wi-Fi Schedule', icon: 'i-schedule', cat: 'Wi-Fi' },
  { id: 'channel-scanner', label: 'Channel Scanner (Wi-Fi)', pageTitle: 'Channel Scanner', icon: 'i-channels', cat: 'Wi-Fi' },
  { id: 'operation-mode', label: 'Operation Mode', pageTitle: 'Access Point & Operation Mode (Wired / Wireless AP)', icon: 'i-ap', cat: 'Wi-Fi' },
  { id: 'extend-wi-fi', label: 'Extend Wi-Fi (Repeater)', icon: 'i-ext', cat: 'Wi-Fi' },
  { id: 'mesh-wi-fi', label: 'Mesh Wi-Fi', icon: 'i-mesh', cat: 'Wi-Fi' },
  { id: 'beacons', label: 'Beacons (Access Point Fleet)', pageTitle: 'Beacons', icon: 'i-beacon', cat: 'Network' },
  { id: 'connection-vlan', label: 'Connection & VLAN (Internet / WAN)', pageTitle: 'Internet Connection & VLAN', icon: 'i-wan', cat: 'Internet' },
  { id: 'dual-wan', label: 'Dual WAN', icon: 'i-dualwan', cat: 'Internet' },
  { id: 'dynamic-dns', label: 'Dynamic DNS', icon: 'i-dns', cat: 'Internet' },
  { id: 'ipv6', label: 'IPv6', icon: 'i-ipv6', cat: 'Internet' },
  { id: 'local-network', label: 'Local Network (LAN, DHCP, DNS & VLANs)', pageTitle: 'Local Network (LAN)', icon: 'i-lan', cat: 'Network' },
  { id: 'network-segments', label: 'Network Segments (VLANs & Wi-Fi)', icon: 'i-segments', cat: 'Network' },
  { id: 'live-monitor', label: 'Live Monitor (Traffic)', pageTitle: 'Live Traffic Monitor', icon: 'i-traffic', cat: 'Traffic' },
  { id: 'speed-uptime', label: 'Speed & Uptime (Internet speed & downtime log)', pageTitle: 'Speed & Uptime', icon: 'i-gauge', cat: 'Traffic' },
  { id: 'usage-history', label: 'Usage History', icon: 'i-chart', cat: 'Traffic' },
  { id: 'sqm', label: 'SQM (Smart Queue)', pageTitle: 'SQM (Smart Queue)', icon: 'i-sliders', cat: 'Traffic' },
  { id: 'packet-steering', label: 'Packet Steering (CPU cores)', pageTitle: 'Packet Steering', icon: 'i-steering', cat: 'Traffic' },
  { id: 'protection-adblock', label: 'Protection & Adblock (Network Protection)', pageTitle: 'Protection & Adblock', icon: 'i-shield', cat: 'Security' },
  { id: 'parental-controls', label: 'Parental Controls', icon: 'i-kids', cat: 'Security' },
  { id: 'port-forwarding', label: 'Port Forwarding', icon: 'i-forward', cat: 'Security' },
  { id: 'dmz', label: 'DMZ', icon: 'i-shield-alert', cat: 'Security' },
  { id: 'upnp', label: 'UPnP', icon: 'i-plug', cat: 'Security' },
  { id: 'firewall-offload', label: 'Firewall & Offload (Flow offload)', pageTitle: 'Firewall & Offload', icon: 'i-fire', cat: 'Security' },
  { id: 'access-map', label: 'Access Map (who can reach what)', pageTitle: 'Access Map', icon: 'i-route', cat: 'Security' },
  { id: 'wireguard-openvpn', label: 'WireGuard & OpenVPN (VPN)', pageTitle: 'WireGuard & OpenVPN', icon: 'i-vpn', cat: 'VPN' },
  { id: 'tailscale', label: 'Tailscale', icon: 'i-link', cat: 'VPN' },
  { id: 'usb-storage', label: 'USB Storage (Sharing)', pageTitle: 'USB Storage', icon: 'i-usb', cat: 'Storage' },
  { id: 'services-tasks', label: 'Services & Tasks (Startup & scheduled tasks)', pageTitle: 'Services & Tasks', icon: 'i-tasks', cat: 'Storage' },
  { id: 'network-doctor', label: 'Network Doctor', icon: 'i-doctor', cat: 'System' },
  { id: 'config-health', label: 'Config Health', pageTitle: 'Config Health', icon: 'i-health', cat: 'System' },
  { id: 'diagnostics', label: 'Diagnostics (Ping / Traceroute / DNS)', pageTitle: 'Diagnostics', icon: 'i-diag', cat: 'System' },
  { id: 'firmware-backup', label: 'Firmware & Backup (Reset)', pageTitle: 'Firmware & Backup', icon: 'i-cpu', cat: 'System' },
  { id: 'software', label: 'Software (Packages & Flux updates)', pageTitle: 'Software & Flux Updates', icon: 'i-pkg', cat: 'System' },
  { id: 'administration', label: 'Administration (Clock / SSH / Reboot)', pageTitle: 'Administration', icon: 'i-key', cat: 'System' },
  { id: 'alerts', label: 'Alerts (ntfy & Telegram)', pageTitle: 'Alerts', icon: 'i-bell', cat: 'System' },
  { id: 'change-history', label: 'Change History (Undo)', pageTitle: 'Change History', icon: 'i-history', cat: 'System' },
  { id: 'led-config', label: 'LED Config (Night mode / triggers)', pageTitle: 'LED Config', icon: 'i-bulb', cat: 'System' },
  { id: 'system-log', label: 'System Log (Router & kernel)', pageTitle: 'System Log', icon: 'i-log', cat: 'System' }
];

export const titles: Record<string, string> = Object.fromEntries(
  QUICK_PAGES.map((p) => [p.id, p.label])
);

export function pageMeta(id: string): { tabLabel?: string; hubTitle?: string; navLabel?: string } {
  for (const hub of Object.values(HUBS)) {
    const t = hub.tabs.find((x) => x.id === id);
    if (t) return { tabLabel: t.label, hubTitle: hub.title };
  }
  for (const g of nav) {
    const n = g.items.find((x) => x.id === id);
    if (n) return { navLabel: n.label };
  }
  return {};
}

const PAGE_TONES: Record<string, NavTone> = {
  'guest-wi-fi': 'good',
  'iot-wi-fi': 'warn',
  'parental-controls': 'violet',
  'firewall-offload': 'crit',
  'setup-wizard': 'accent'
};

const QUICK_BY_ID: Record<string, QuickPage> = Object.fromEntries(QUICK_PAGES.map((p) => [p.id, p]));

/** Resolve semantic icon tone matching Overview & Sidebar for any route/tab id. */
export function navToneFor(id: string): NavTone {
  if (id in PAGE_TONES) return PAGE_TONES[id]!; // key presence checked above
  for (const g of nav) {
    const hit = g.items.find((it) => it.id === id || it.matches?.includes(id));
    if (hit?.tone) return hit.tone;
  }
  return 'accent';
}

/** Resolve icon symbol & semantic tone for any page or hub tab heading badge. */
export function pageVisual(id: string): { icon: string; tone: NavTone } {
  const qp = QUICK_BY_ID[id];
  if (qp) return { icon: qp.icon, tone: navToneFor(id) };
  for (const g of nav) {
    const hit = g.items.find((it) => it.id === id || it.matches?.includes(id));
    if (hit) return { icon: hit.icon, tone: hit.tone ?? 'accent' };
  }
  return { icon: 'i-dashboard', tone: navToneFor(id) };
}

export function buildPageSearchText(p: QuickPage): string {
  const meta = pageMeta(p.id);
  return [p.label, p.pageTitle, meta.tabLabel, meta.hubTitle, meta.navLabel, p.cat]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/** Text as it is compared in the search: "Wi-Fi", "wifi" and "WiFi" are the same. */
export function foldText(text: string): string {
  return text.toLowerCase().replace(/(\p{L})-(?=\p{L})/gu, '$1').replace(/[’']/g, '').trim();
}

export function matchesQuery(haystack: string, query: string): boolean {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  const text = foldText(haystack);
  return words.every((w) => text.includes(w));
}

const TAB_TO_HUB: Record<string, string> = Object.fromEntries(
  Object.entries(HUBS).flatMap(([hubId, h]) => h.tabs.map((t) => [t.id, hubId]))
);

// ---- Addresses --------------------------------------------------------------
// The id of a page or tab is its name in the address, and that is its label (user decision 2026-12-29):
// #overview, #wi-fi-mesh/main-wi-fi/2.4ghz, #local-network/active-leases. tests/sub-tabs.test.ts checks it.

export interface Place {
  id: string;
  tab: string;
  /** Open tabs inside the page, outermost first. */
  sub: string[];
}

/** Where an address leads: the page, its hub tab, and the tabs inside the page. */
export function locatePage(id: string, parts: readonly string[] = []): Place {
  if (id in HUBS) return { id, tab: parts[0] ?? '', sub: parts.slice(1) };
  if (id in TAB_TO_HUB) return { id: TAB_TO_HUB[id]!, tab: id, sub: [...parts] }; // key presence checked above
  return { id, tab: '', sub: [...parts] };
}

/** Writes an address. Names from the router (interfaces, zones) are encoded: no "/" and no ";" of a hand-off. */
export const addressOf = (p: Place): string =>
  [p.id, p.tab, ...p.sub.map(encodeURIComponent)].filter(Boolean).join('/');

/** The hub tab that shows when the address names none. */
export const openHubTab = (id: string, tab: string): string => tab || (HUBS[id]?.tabs[0]?.id ?? '');

/** Resolve a bare Hub tab route (e.g. "main-wi-fi") to its parent Hub route ("wi-fi-mesh", "main-wi-fi"). */
export function resolveRoute(id: string, tab = ''): { id: string; tab: string } {
  if (!tab && id in TAB_TO_HUB) {
    return { id: TAB_TO_HUB[id]!, tab: id }; // key presence checked above
  }
  return { id, tab };
}

/**
 * Page title for a route, taken from the navigation itself so every page names
 * itself exactly as the sidebar/tab the user clicked (one source of truth, never hand-typed).
 * No menu name above it: the sidebar and the tab strip already show where the page is.
 */
export function pageMetaFor(route: string, tab = ''): { title: string } {
  const hub = HUBS[route];
  if (hub) {
    const t = hub.tabs.find((x) => x.id === tab) ?? hub.tabs[0];
    return { title: t?.label ?? hub.title };
  }
  for (const g of nav) {
    const it = g.items.find((i) => i.id === route);
    if (it) return { title: it.label };
  }
  return { title: '' };
}

/**
 * Pages that only do something on the router that routes the network. On an Adopted AP (DHCP and
 * firewall off, bridged to the Gateway) they show "Managed by Gateway" with the reason instead of
 * settings that would be ignored or would break the mesh (e.g. a second Guest network with no DHCP).
 */
export const GATEWAY_ONLY_PAGES: Record<string, string> = {
  'guest-wi-fi': 'Guest Wi-Fi is set up on the Gateway. This access point broadcasts the same network when the Gateway shares it (Guest Wi-Fi, "Broadcast on access points").',
  'iot-wi-fi': 'IoT Wi-Fi is set up on the Gateway. This access point broadcasts the same network when the Gateway shares it (IoT Wi-Fi, "Broadcast on access points").',
  'extend-wi-fi': 'This router is wired to the Gateway as an access point, so it does not extend another Wi-Fi.',
  'operation-mode': "This router's mode is set from the Gateway (Beacons, then Manage). To use it on its own, leave the mesh in Mesh Wi-Fi first.",
  'network-segments': 'Network segments are created on the Gateway. Their Wi-Fi is broadcast by the Gateway only, not by this access point.',
  'dual-wan': 'Internet connections are handled by the Gateway.',
  'dynamic-dns': 'Dynamic DNS runs on the Gateway, which holds the internet connection.',
  sqm: 'SQM runs on the Gateway, where the internet connection is.',
  'port-forwarding': 'Port forwarding is done by the Gateway, which faces the internet.',
  dmz: 'DMZ is set on the Gateway, which faces the internet.',
  upnp: 'UPnP runs on the Gateway, which faces the internet.',
  'firewall-offload': "This access point's firewall is off; the Gateway's firewall protects every device.",
  'protection-adblock': 'Ad and threat blocking runs on the Gateway, which answers DNS for every device.',
  'parental-controls': "Parental controls run on the Gateway: every device uses the Gateway's DNS and firewall, so rules set here would have no effect.",
  'wireguard-openvpn': 'WireGuard and OpenVPN run on the Gateway, which holds the internet connection and the firewall.',
  ipv6: "IPv6 comes from the Gateway; this access point's IPv6 service is off and devices get their IPv6 addresses from the Gateway."
};

/**
 * Tabs of a page that stay usable on an Adopted AP, where only one tab is the Gateway's job
 * (page id → tab id → reason). The page shows the same "Managed by Gateway" panel in that tab.
 */
export const GATEWAY_ONLY_TABS: Record<string, Record<string, string>> = {
  'local-network': { 'dns-local-names': "Devices use the Gateway's DNS, so DNS settings and local names are set on the Gateway." }
};

/** The reason a page tab is the Gateway's job on an Adopted AP, or '' when the tab works there. */
export function gatewayOnlyTabReason(page: string, tab: string): string {
  return GATEWAY_ONLY_TABS[page]?.[tab] ?? '';
}
