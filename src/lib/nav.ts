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
      { id: 'map', label: 'Overview', icon: 'i-dashboard', tone: 'accent', matches: ['map', 'wizard'] },
      { id: 'devices', label: 'Devices', icon: 'i-devices', tone: 'indigo', matches: ['devices'] }
    ]
  },
  {
    label: 'Network',
    items: [
      { id: 'hub-wifi', label: 'Wi-Fi & Mesh', icon: 'i-wifi', tone: 'cyan', matches: ['hub-wifi', 'wireless', 'wifischedule', 'guest', 'iot', 'channels', 'extend', 'apmode', 'mesh'] },
      { id: 'hub-wan', label: 'Internet (WAN)', icon: 'i-wan', tone: 'good', matches: ['hub-wan', 'wan', 'dualwan', 'ddns', 'ipv6'] },
      { id: 'lan', label: 'Local Network', icon: 'i-lan', tone: 'sky', matches: ['lan'] },
      { id: 'segments', label: 'Network Segments', icon: 'i-segments', tone: 'violet', matches: ['segments'] },
      { id: 'hub-traffic', label: 'Traffic & Performance', icon: 'i-traffic', tone: 'teal', matches: ['hub-traffic', 'traffic', 'speedlog', 'usage', 'qos', 'steering'] },
      { id: 'hub-security', label: 'Security & Firewall', icon: 'i-shield', tone: 'warn', matches: ['hub-security', 'aiprotect', 'parental', 'portfwd', 'dmz', 'upnp', 'firewall', 'accessmap'] },
      { id: 'beacons', label: 'Beacons', icon: 'i-beacon', tone: 'orange', matches: ['beacons'] },
      { id: 'hub-vpn', label: 'VPN', icon: 'i-vpn', tone: 'fuchsia', matches: ['hub-vpn', 'vpn', 'tailscale'] }
    ]
  },
  {
    label: 'System',
    items: [
      { id: 'hub-storage', label: 'Storage & Services', icon: 'i-services', tone: 'rose', matches: ['hub-storage', 'usb', 'services'] },
      { id: 'hub-diag', label: 'Diagnostics & Logs', icon: 'i-diag', tone: 'lime', matches: ['hub-diag', 'doctor', 'health', 'diag', 'log'] },
      { id: 'hub-system', label: 'System & Admin', icon: 'i-admin', tone: 'slate', matches: ['hub-system', 'firmware', 'software', 'admin', 'alerts', 'history', 'leds', 'wizard'] }
    ]
  }
];

export interface HubTab { id: string; label: string; }

export const HUBS: Record<string, { title: string; tabs: HubTab[] }> = {
  'hub-wifi': {
    title: 'Wi-Fi & Mesh',
    tabs: [
      { id: 'wireless', label: 'Main Wi-Fi' },
      { id: 'wifischedule', label: 'Wi-Fi Schedule' },
      { id: 'guest', label: 'Guest Wi-Fi' },
      { id: 'iot', label: 'IoT Wi-Fi' },
      { id: 'channels', label: 'Channel Scanner' },
      { id: 'apmode', label: 'Operation Mode' },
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
    title: 'Traffic & Performance',
    tabs: [
      { id: 'traffic', label: 'Live Monitor' },
      { id: 'speedlog', label: 'Speed & Uptime' },
      { id: 'usage', label: 'Usage History' },
      { id: 'qos', label: 'SQM' },
      { id: 'steering', label: 'Packet Steering' }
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
      { id: 'firewall', label: 'Firewall & Offload' },
      { id: 'accessmap', label: 'Access Map' }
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
      { id: 'services', label: 'Services & Tasks' }
    ]
  },
  'hub-diag': {
    title: 'Diagnostics & Logs',
    tabs: [
      { id: 'doctor', label: 'Network Doctor' },
      { id: 'health', label: 'Config Health' },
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
      { id: 'alerts', label: 'Alerts' },
      { id: 'history', label: 'Change History' },
      { id: 'leds', label: 'LED Config' },
      { id: 'wizard', label: 'Setup Wizard' }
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
  { id: 'map', label: 'Overview (Network Map)', pageTitle: 'Network Map', icon: 'i-dashboard', cat: 'Home' },
  { id: 'wizard', label: 'Setup Wizard', pageTitle: 'Setup Wizard', icon: 'i-wizard', cat: 'Home' },
  { id: 'devices', label: 'Devices', pageTitle: 'Connected & Known Devices', icon: 'i-devices', cat: 'Home' },
  { id: 'wireless', label: 'Main Wi-Fi (Wireless)', pageTitle: 'Main Wi-Fi', icon: 'i-wifi', cat: 'Wi-Fi' },
  { id: 'wifischedule', label: 'Wi-Fi Schedule', pageTitle: 'Wi-Fi Schedule', icon: 'i-schedule', cat: 'Wi-Fi' },
  { id: 'guest', label: 'Guest Wi-Fi', icon: 'i-guest', cat: 'Wi-Fi' },
  { id: 'iot', label: 'IoT Wi-Fi', icon: 'i-smart-home', cat: 'Wi-Fi' },
  { id: 'channels', label: 'Channel Scanner (Wi-Fi)', pageTitle: 'Channel Scanner', icon: 'i-channels', cat: 'Wi-Fi' },
  { id: 'apmode', label: 'Operation Mode', pageTitle: 'Access Point & Operation Mode (Wired / Wireless AP)', icon: 'i-ap', cat: 'Wi-Fi' },
  { id: 'extend', label: 'Extend Wi-Fi (Repeater)', icon: 'i-ext', cat: 'Wi-Fi' },
  { id: 'mesh', label: 'Mesh Wi-Fi', icon: 'i-mesh', cat: 'Wi-Fi' },
  { id: 'beacons', label: 'Beacons (Access Point Fleet)', pageTitle: 'Beacons', icon: 'i-beacon', cat: 'Network' },
  { id: 'wan', label: 'Connection & VLAN (Internet / WAN)', pageTitle: 'Internet Connection & VLAN', icon: 'i-wan', cat: 'Internet' },
  { id: 'dualwan', label: 'Dual WAN', icon: 'i-dualwan', cat: 'Internet' },
  { id: 'ddns', label: 'Dynamic DNS', icon: 'i-dns', cat: 'Internet' },
  { id: 'ipv6', label: 'IPv6', icon: 'i-ipv6', cat: 'Internet' },
  { id: 'lan', label: 'Local Network (LAN, DHCP, DNS & VLANs)', pageTitle: 'Local Network (LAN)', icon: 'i-lan', cat: 'Network' },
  { id: 'segments', label: 'Network Segments (VLANs & Wi-Fi)', icon: 'i-segments', cat: 'Network' },
  { id: 'traffic', label: 'Live Monitor (Traffic)', pageTitle: 'Live Traffic Monitor', icon: 'i-traffic', cat: 'Traffic' },
  { id: 'speedlog', label: 'Speed & Uptime (Internet speed & downtime log)', pageTitle: 'Speed & Uptime', icon: 'i-gauge', cat: 'Traffic' },
  { id: 'usage', label: 'Usage History', icon: 'i-chart', cat: 'Traffic' },
  { id: 'qos', label: 'SQM (Smart Queue)', pageTitle: 'SQM (Smart Queue)', icon: 'i-sliders', cat: 'Traffic' },
  { id: 'steering', label: 'Packet Steering (CPU cores)', pageTitle: 'Packet Steering', icon: 'i-steering', cat: 'Traffic' },
  { id: 'aiprotect', label: 'Protection & Adblock (Network Protection)', pageTitle: 'Protection & Adblock', icon: 'i-shield', cat: 'Security' },
  { id: 'parental', label: 'Parental Controls', icon: 'i-kids', cat: 'Security' },
  { id: 'portfwd', label: 'Port Forwarding', icon: 'i-forward', cat: 'Security' },
  { id: 'dmz', label: 'DMZ', icon: 'i-shield-alert', cat: 'Security' },
  { id: 'upnp', label: 'UPnP', icon: 'i-plug', cat: 'Security' },
  { id: 'firewall', label: 'Firewall & Offload (Flow offload)', pageTitle: 'Firewall & Offload', icon: 'i-fire', cat: 'Security' },
  { id: 'accessmap', label: 'Access Map (who can reach what)', pageTitle: 'Access Map', icon: 'i-route', cat: 'Security' },
  { id: 'vpn', label: 'WireGuard & OpenVPN (VPN)', pageTitle: 'WireGuard & OpenVPN', icon: 'i-vpn', cat: 'VPN' },
  { id: 'tailscale', label: 'Tailscale', icon: 'i-link', cat: 'VPN' },
  { id: 'usb', label: 'USB Storage (Sharing)', pageTitle: 'USB Storage', icon: 'i-usb', cat: 'Storage' },
  { id: 'services', label: 'Services & Tasks (Startup & scheduled tasks)', pageTitle: 'Services & Tasks', icon: 'i-tasks', cat: 'Storage' },
  { id: 'doctor', label: 'Network Doctor', icon: 'i-doctor', cat: 'System' },
  { id: 'health', label: 'Config Health', pageTitle: 'Config Health', icon: 'i-health', cat: 'System' },
  { id: 'diag', label: 'Diagnostics (Ping / Traceroute / DNS)', pageTitle: 'Diagnostics', icon: 'i-diag', cat: 'System' },
  { id: 'firmware', label: 'Firmware & Backup (Reset)', pageTitle: 'Firmware & Backup', icon: 'i-cpu', cat: 'System' },
  { id: 'software', label: 'Software (Packages & Flux updates)', pageTitle: 'Software & Flux Updates', icon: 'i-pkg', cat: 'System' },
  { id: 'admin', label: 'Administration (Clock / SSH / Reboot)', pageTitle: 'Administration', icon: 'i-key', cat: 'System' },
  { id: 'alerts', label: 'Alerts (ntfy & Telegram)', pageTitle: 'Alerts', icon: 'i-bell', cat: 'System' },
  { id: 'history', label: 'Change History (Undo)', pageTitle: 'Change History', icon: 'i-history', cat: 'System' },
  { id: 'leds', label: 'LED Config (Night mode / triggers)', pageTitle: 'LED Config', icon: 'i-bulb', cat: 'System' },
  { id: 'log', label: 'System Log (Router & kernel)', pageTitle: 'System Log', icon: 'i-log', cat: 'System' }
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
  guest: 'good',
  iot: 'warn',
  parental: 'violet',
  firewall: 'crit',
  wizard: 'accent'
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

/** Resolve a bare Hub tab route (e.g. "wireless") to its parent Hub route ("hub-wifi", "wireless"). */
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
  guest: 'Guest Wi-Fi is created on the Gateway and synced to this access point.',
  iot: 'IoT Wi-Fi is created on the Gateway and synced to this access point.',
  extend: 'This router is wired to the Gateway as an access point, so it does not extend another Wi-Fi.',
  apmode: "This router's mode is set from the Gateway (Beacons, then Manage). To use it on its own, leave the mesh in Mesh Wi-Fi first.",
  segments: 'Network segments (VLANs) are created on the Gateway; this access point only carries them.',
  dualwan: 'Internet connections are handled by the Gateway.',
  ddns: 'Dynamic DNS runs on the Gateway, which holds the internet connection.',
  qos: 'SQM runs on the Gateway, where the internet connection is.',
  portfwd: 'Port forwarding is done by the Gateway, which faces the internet.',
  dmz: 'DMZ is set on the Gateway, which faces the internet.',
  upnp: 'UPnP runs on the Gateway, which faces the internet.',
  firewall: "This access point's firewall is off; the Gateway's firewall protects every device.",
  aiprotect: 'Ad and threat blocking runs on the Gateway, which answers DNS for every device.',
  parental: "Parental controls run on the Gateway: every device uses the Gateway's DNS and firewall, so rules set here would have no effect.",
  vpn: 'WireGuard and OpenVPN run on the Gateway, which holds the internet connection and the firewall.',
  ipv6: "IPv6 comes from the Gateway; this access point's IPv6 service is off and devices get their IPv6 addresses from the Gateway."
};

/**
 * Tabs of a page that stay usable on an Adopted AP, where only one tab is the Gateway's job
 * (page id → tab id → reason). The page shows the same "Managed by Gateway" panel in that tab.
 */
export const GATEWAY_ONLY_TABS: Record<string, Record<string, string>> = {
  lan: { dns: "Devices use the Gateway's DNS, so DNS settings and local names are set on the Gateway." }
};

/** The reason a page tab is the Gateway's job on an Adopted AP, or '' when the tab works there. */
export function gatewayOnlyTabReason(page: string, tab: string): string {
  return GATEWAY_ONLY_TABS[page]?.[tab] ?? '';
}
