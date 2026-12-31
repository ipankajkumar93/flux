// Every fixed fallback, example and timeout Flux uses, in one place (U-R4). Code reads the router first
// and falls back to these only when nothing could be read. The addresses are OpenWrt's factory defaults
// or well-known public resolvers, never a guess about one particular router.

/** OpenWrt's factory LAN address: the fallback when the router's own LAN address cannot be read. */
export const OPENWRT_LAN_IP = '192.168.1.1';
/** First address suggested for an access point behind a factory-default gateway, and the next one. */
export const AP_SUGGESTED_IP = '192.168.1.2';
export const AP_SUGGESTED_IP_ALT = '192.168.1.3';
export const DEFAULT_NETMASK = '255.255.255.0';

/** Network segments: the gateway offered for a new segment, and the last-resort pick when every candidate is taken. */
export const SEGMENT_DEFAULT_GW = '192.168.10.1';
export const SEGMENT_FALLBACK_GW = '10.99.0.1';

/** WireGuard server tunnel subnet and the first peer address in it. */
export const WG_DEFAULT_SUBNET = '10.66.66.1/24';
export const WG_DEFAULT_PEER_IP = '10.66.66.2/32';

/** Public resolvers (Cloudflare, Google, Quad9, AdGuard). */
export const PUBLIC_DNS = {
  cloudflare: ['1.1.1.1', '1.0.0.1'],
  google: ['8.8.8.8', '8.8.4.4'],
  quad9: ['9.9.9.9', '149.112.112.112'],
  adguard: ['94.140.14.14', '94.140.15.15']
} as const;
/** DNS server a VPN client config gets when none was given. */
export const DEFAULT_CLIENT_DNS = PUBLIC_DNS.cloudflare[0];
/** Host pinged to check Internet reachability (WAN test, uptime monitor). */
export const PROBE_HOST = PUBLIC_DNS.cloudflare[0];
/** Hosts Dual WAN tracks to decide whether a link is up. */
export const DEFAULT_TRACK_IPS: string[] = [PUBLIC_DNS.google[0], PUBLIC_DNS.cloudflare[0]];
/** Addresses that only answer DNS, so a TCP/HTTP probe against them says nothing about the link. */
export const DNS_ONLY_IPS = new Set<string>([...PUBLIC_DNS.cloudflare, ...PUBLIC_DNS.google, PUBLIC_DNS.quad9[0]]);
/** Quick-pick targets on the Diagnostics screen. */
export const DIAG_TARGETS = { ip: [PUBLIC_DNS.cloudflare[0], PUBLIC_DNS.google[0]], host: 'openwrt.org' } as const;

/** Example values shown as input placeholders only; never submitted. */
export const EXAMPLE = {
  hostIp: '192.168.1.50',
  lanSubnet: '192.168.1.0/24',
  segmentGw: '192.168.20.1',
  /** A filtering resolver, as an example of a custom DNS server for a segment. */
  segmentDns: '1.1.1.3',
  domain: 'example.org',
  /** RFC 5737 documentation addresses for a static WAN. */
  wanIp: '203.0.113.42',
  wanGw: '203.0.113.1',
  /** Public address the demo/mock build reports (RFC 5737). */
  publicIp: '203.0.113.47'
} as const;

/** Router call timeouts (ms), by the call they bound. */
export const TIMEOUT_MS = {
  /** HW-34: `network restart` may not answer (the link drops); how long to wait for the router to be back. */
  networkRestartCall: 8_000,
  networkRestartBack: 90_000,
  /** HW-32: how long an apk add/del waits for another apk run's database lock. */
  apkLockWait: 30_000,
  /** Any ubus call that does not name its own timeout. */
  call: 15_000,
  /** Reachability probe while the router is marked unreachable. */
  sessionProbe: 3_500,
  /** Re-check after a confirm window, before deciding a change was kept. */
  confirmProbe: 4_000,
  /** uci apply that moves the router's address: the old address stops answering. */
  applyIpChange: 8_000,
  factoryReset: 60_000,
  meshStatus: 8_000,
  /** Status read that confirms a beacon stored a pushed profile. */
  meshStatusConfirm: 10_000,
  meshCheckGateway: 15_000,
  /** The backhaul service answers after the scan it may be in the middle of. */
  backhaul: 20_000,
  /** Mesh join/leave/push: the node applies its config before answering. */
  meshAction: 30_000,
  /** Gateway-side adoption (U-TD13): sign-in + the router's join, bounded by rpcd's 30 s, plus transport. */
  meshAdopt: 40_000,
  /** Gateway-side LAN scan for standalone Flux routers (up to 3 batches of 16 identity probes). */
  meshReadyScan: 30_000,
  /** One beacon's read batch in the fleet poll and audit. */
  nodeBatch: 10_000,
  hostapdClients: 8_000,
  deviceStatus: 4_000,
  monitorProbe: 12_000,
  speedJob: 8_000,
  speedStart: 25_000,
  wanPing: 12_000,
  diagnostics: 25_000,
  wifiScan: 20_000,
  rebootProbe: 3_000,
  publicIpLookup: 5_000,
  /** Health probes before `uci confirm` (U-TD1): time from apply for services to come back (user Q1). */
  healthProbe: 45_000,
  /** …when an enabled 5 GHz radio may need a DFS channel check (auto or channel 52–144). */
  healthProbeDfs: 75_000,
  /** One probe read (status / service list) during the health wait. */
  healthRead: 5_000,
  /** HW-22: how long a Wi-Fi uplink must stay stuck (NO_DEVICE) before Flux brings it back. */
  uplinkStuck: 6_000,
  /** HW-22: how long Flux watches a Wi-Fi uplink after a rollback. */
  uplinkWatch: 30_000,
  /** HW-30: how long an AP next to a Wi-Fi uplink must stay off the air before Flux restarts its radio. */
  apDarkStuck: 8_000,
  /** HW-30: how long Flux watches those APs after a Wi-Fi change is kept or rolled back. */
  apDarkWatch: 40_000,
  /** HW-30: a radio is not restarted again within this time on the same router. */
  apReviveQuiet: 60_000,
  /** HW-30: flux.monitor revive_ap restarts a radio (down + up), a few seconds. */
  apRevive: 30_000,
  /** LAN-06: flux.monitor dhcp_servers waits up to 6 s for an answer. */
  dhcpAsk: 15_000,
  /** Probes stop this long before the confirm window closes, so the decision lands before the router's own rollback. */
  healthMargin: 10_000
} as const;

/** Rollback windows (s) for the generic staged-changes apply; Wi-Fi gets room for the DFS health probe (U-TD1). */
export const APPLY_WINDOW_S = { default: 60, wireless: 90 } as const;

/** Poll intervals (ms) for router state. */
export const POLL_MS = {
  /** Only while a router password is missing: how soon one set in LuCI or over SSH ends the warnings. */
  rootPassword: 10_000,
  /** rpcd session keep-alive while the tab is visible. */
  sessionKeepAlive: 180_000,
  /** The same for access point sessions, which last 30 minutes idle and cost a relayed request each. */
  beaconKeepAlive: 600_000,
  /** A refused edit the router would not take back yet (another change waits for Keep). */
  leftoverEdits: 10_000,
  /** An access point that missed a Wi-Fi change: is it back? */
  missedSync: 30_000,
  /** Guest/IoT page: an access point that still checks a shared network. */
  apNets: 5_000,
  /** The same page when every access point has it on the air: one can still lose the way to the Gateway. */
  apNetsOk: 20_000,
  netIpv6: 5_000,
  reachability: 4_000,
  /** Overview's background poll reuses an AP's last answer this long: APs are read every second poll. */
  beaconAnswer: 8_000,
  rebootProbe: 2_500,
  wanStatus: 5_000,
  wanReconnect: 2_500,
  speedJob: 1_200,
  /** Health probe re-check while services come back after an apply (U-TD1). */
  healthProbe: 3_000,
  /** "Ready to adopt" rescan while the Beacons page is open (TO_DO 13: every 10 min). */
  readyAdoptScan: 600_000
} as const;
/** Where the package lists of a stock OpenWrt come from. */
export const PACKAGE_SERVER = 'downloads.openwrt.org';
