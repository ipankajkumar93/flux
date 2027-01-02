// Mock ubus backend for `vite dev` and static GitHub Pages demo (`VITE_MOCK=true`).
// Tree-shaken from normal router production builds (`npm run build`).
import { isIpv4 } from './validate';
import { SECRET_UCI_OPTIONS, hideSecrets, isSecretConfig, maskSecretChanges } from './secretOptions';
export { MOCK_ENABLED } from './mockFlag';
import { realCommand } from './runHelper';
import { withoutRouterLinks } from './routerLinks';
import {
  checkBeaconIpConflict,
  computeProfileRev,
  decryptJoinCode,
  encryptJoinCode,
  generateJoinKey,
  inferMeshRadioBand,
  pickNextFreeMeshIp,
  type JoinV3Payload,
  type JoinV3Ssid,
  macFilterOf
} from './meshCrypto';
import { sharedNets, type SharedNet } from './sharedNets';
import type { UciSection } from './schemas';
import { createMockHistory, uciFileText } from './mockHistory';
const MOCK_WAN_IP = (typeof location !== 'undefined' && new URLSearchParams(location.search).get('wan')) || '192.168.0.210';
const MOCK_WAN_GW = MOCK_WAN_IP.startsWith('192.168.0.') ? '192.168.0.1' : '203.0.113.1';

type Seed = { name: string; kind: string; band: '5' | '24' | 'wired'; dbm?: number };

const SEED: Seed[] = [
  { name: 'Living Room Apple TV', kind: 'tv', band: '5', dbm: -48 },
  { name: "Krish's iPhone 15", kind: 'phone', band: '5', dbm: -52 },
  { name: "Maya's MacBook Pro", kind: 'laptop', band: '5', dbm: -57 },
  { name: 'Office iMac', kind: 'desktop', band: '5', dbm: -45 },
  { name: 'iPad Pro', kind: 'tablet', band: '5', dbm: -61 },
  { name: 'PlayStation 5', kind: 'game', band: '5', dbm: -55 },
  { name: 'Kitchen Echo Dot', kind: 'speaker', band: '24', dbm: -68 },
  { name: 'Nest Thermostat', kind: 'generic', band: '24', dbm: -74 },
  { name: 'Home Server (NAS)', kind: 'desktop', band: 'wired' },
  { name: 'Office Printer', kind: 'printer', band: 'wired' }
];

/** U-MESH-EMPTY (as flux.mesh _profile_kind): an empty list counts only with no_networks and a revision. */
function mockExplicitNoNetworks(p: Record<string, unknown>): boolean {
  return Array.isArray(p.ssids) && !p.ssids.length && p.no_networks === true && typeof p.profile_rev === 'string' && p.profile_rev !== '';
}

function mac(i: number): string {
  const h = (n: number) => n.toString(16).padStart(2, '0');
  return `DE:AD:BE:${h((i >> 8) & 0xff)}:${h(i & 0xff)}:${h((i * 37) & 0xff)}`.toUpperCase();
}
function ip(i: number): string {
  return `192.168.1.${100 + i}`;
}

// Phase 6 E2E (demo only): with localStorage flux-mock-hostile=1 the router data an attacker controls
// (DHCP hostnames, neighbour SSIDs, log lines) carries script payloads; the UI must show them as text.
export const MOCK_HOSTILE_PAYLOADS = [
  '<img src=x onerror="window.__fluxXss=1">',
  '"><svg onload="window.__fluxXss=1">',
  "javascript:window.__fluxXss=1//",
  '‮evil ﷽ 名前 🔥 Ω'
];
const MOCK_HOSTILE = (() => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('flux-mock-hostile') === '1';
  } catch {
    return false;
  }
})();
const DEVICES = SEED.map((s, i) => ({
  ...s,
  name: MOCK_HOSTILE && i < MOCK_HOSTILE_PAYLOADS.length ? MOCK_HOSTILE_PAYLOADS[i]! : s.name,
  mac: mac(i + 1),
  ip: ip(i + 1)
}));
// IPv6-only Wi-Fi station: no IPv4 lease, ARP or neighbor entry, like the 2026-12-14 user report.
// Shapes follow luci-rpc (openwrt-25.12 rpcd-mod-luci): hints ip6addrs[], dhcp6_leases ip6addr/ip6addrs (with /prefix).
const V6_ONLY_DEVICE = { name: 'Garden Sensor Hub', mac: 'DE:AD:BE:00:60:01', band: '5' as const, dbm: -63, ip6: 'fd00:f1ac::60' };
const now = Math.floor(Date.now() / 1000);
const UPTIME = 6 * 86400 + 4 * 3600 + 23 * 60;

/** A mock UCI section: UCI option values plus the `.type`/`.name`/`.anonymous` metadata ubus returns. */
type MockSection = Record<string, string | string[] | boolean | number | undefined>;

const MOCK_GW_MAC = '02:11:22:33:44:01';
/** Demo: the hidden network between the routers (Wireless Backhaul). */
const MOCK_LINK: MockSection = {
  '.type': 'wifi-iface', network: 'lan', wds: '1', ssid: 'flux-bh-1a2b3c4d', encryption: 'sae', key: '00112233445566778899aabbccddeeff'
};
const MOCK_UCI: Record<string, Record<string, MockSection>> = {
  system: {
    '@system[0]': { '.type': 'system', hostname: 'flux-demo', timezone: 'UTC', zonename: 'UTC' },
    ntp: { '.type': 'timeserver', enabled: '1', server: ['0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org'] },
    led_status: { '.type': 'led', name: 'Status LED', sysfs: 'blue:status', trigger: 'netdev', dev: 'br-lan', interval: '50', mode: ['link', 'tx', 'rx'], default: '1' }
  },
  network: {
    globals: { '.type': 'globals', ula_prefix: 'fd12:3456:789a::/48' },
    cfg_br_lan: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2', 'lan3', 'lan4'] },
    lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0', ip6assign: '60' },
    wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1' },
    wan6: { '.type': 'interface', proto: 'dhcpv6', disabled: '0' },
    // Demo WireGuard client (VPN → Client tab, kill switch card). Keys are documentation placeholders.
    vpnc_office: { '.type': 'interface', proto: 'wireguard', private_key: 'MOCK-PRIVATE-KEY', addresses: ['10.9.0.2/32'] },
    vpnc_office_peer: {
      '.type': 'wireguard_vpnc_office',
      description: 'Office VPN',
      public_key: 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=',
      endpoint_host: 'vpn.example.com',
      endpoint_port: '51820',
      allowed_ips: ['0.0.0.0/0'],
      route_allowed_ips: '1'
    }
  },
  dhcp: {
    '@dnsmasq[0]': { '.type': 'dnsmasq', domain: 'lan', rebind_protection: '1' },
    lan: { '.type': 'dhcp', interface: 'lan', start: '100', limit: '150', leasetime: '12h', ra: 'server', dhcpv6: 'server' }
  },
  wireless: {
    radio0: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', country: 'US' },
    default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home-5G', encryption: 'sae-mixed', key: 'FluxRouter1!', wmm: '1', ieee80211r: '1', ft_over_ds: '0', ieee80211k: '1', ieee80211v: '1', bss_transition: '1' },
    radio1: { '.type': 'wifi-device', band: '2g', channel: '6', htmode: 'HE20', country: 'US' },
    default_radio1: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home-2.4G', encryption: 'sae-mixed', key: 'FluxRouter1!', wmm: '1', ieee80211r: '1', ft_over_ds: '0', ieee80211k: '1', ieee80211v: '1', bss_transition: '1' },
    radio2: { '.type': 'wifi-device', band: '6g', channel: '37', htmode: 'HE160', country: 'US' },
    default_radio2: { '.type': 'wifi-iface', device: 'radio2', mode: 'ap', network: 'lan', ssid: 'Home-6G', encryption: 'sae', key: 'FluxRouter1!', ieee80211w: '2', wmm: '1', ieee80211r: '1', ft_over_ds: '0', ieee80211k: '1', ieee80211v: '1', bss_transition: '1' },
    flux_bh_ap: { ...MOCK_LINK, device: 'radio0', mode: 'ap', hidden: '1' },
    flux_bh_ap2: { ...MOCK_LINK, device: 'radio1', mode: 'ap', hidden: '1' }
  },
  firewall: {
    '@defaults[0]': { '.type': 'defaults', synflood_protect: '1', drop_invalid: '1', flow_offloading: '0' },
    lan: { '.type': 'zone', name: 'lan', input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT', network: ['lan'] },
    wan: { '.type': 'zone', name: 'wan', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1', network: ['wan', 'wan6', 'vpnc_office'] },
    '@forwarding[0]': { '.type': 'forwarding', src: 'lan', dest: 'wan' },
    // DEVICES is a fixed 10-entry table built from SEED, so the indexes used below are in range.
    parental_demo_sched_1: { '.type': 'rule', name: `Parental: ${DEVICES[1]!.name}`, src: 'lan', dest: 'wan', src_mac: DEVICES[1]!.mac, proto: 'all', target: 'REJECT', weekdays: 'Mon Tue Wed Thu Fri', start_time: '21:00', stop_time: '23:59:59', enabled: '1' },
    parental_demo_sched_2: { '.type': 'rule', name: `Parental: ${DEVICES[1]!.name} (part 2)`, src: 'lan', dest: 'wan', src_mac: DEVICES[1]!.mac, proto: 'all', target: 'REJECT', weekdays: 'Mon Tue Wed Thu Fri', start_time: '00:00:00', stop_time: '07:00', enabled: '1' },
    parental_demo_pause: { '.type': 'rule', name: `Parental Pause: ${DEVICES[4]!.name}`, src: 'lan', dest: 'wan', src_mac: DEVICES[4]!.mac, proto: 'all', target: 'REJECT', enabled: '1' },
    block_demo_ps5: { '.type': 'rule', name: `Block: ${DEVICES[5]!.name}`, src: 'lan', dest: 'wan', src_mac: DEVICES[5]!.mac, proto: 'all', target: 'REJECT', enabled: '1' }
  },
  dropbear: {
    '@dropbear[0]': { '.type': 'dropbear', Port: '22', PasswordAuth: 'on', RootPasswordAuth: 'on' }
  },
  uhttpd: {
    main: { '.type': 'uhttpd', redirect_https: '0' }
  },
  sqm: {
    eth1: { '.type': 'queue', interface: 'eth1', enabled: '1', download: '250000', upload: '50000', script: 'piece_of_cake.qos', linklayer: 'ethernet', overhead: '22' }
  },
  upnpd: {
    config: { '.type': 'upnpd', enabled: '1', secure_mode: '1' }
  },
  ddns: {},
  // HW-47: stock pbr (VERIFIED 25.12.7) ships turned off with uplink 'wan'; the demo can turn it on.
  pbr: {
    config: { '.type': 'pbr', enabled: '0', uplink_interface: 'wan', strict_enforcement: '1' }
  },
  flux: {
    // Demo Wi-Fi schedule (U-SCHED-AP): copied to Adopted APs once they are signed in.
    wifisched_home_2_4g: { '.type': 'wifisched', ssid: 'Home-2.4G', enabled: '1', days: ['mon', 'tue', 'wed', 'thu', 'fri'], off_from: '23:30', off_to: '06:30', mirror: '1' },
    usage: { '.type': 'usage', persist: '0' },
    autochan: { '.type': 'autochan', mode: 'suggest' },
    monitor: {
      '.type': 'monitor',
      persist_flash: '0',
      probe_enabled: '1',
      probe_interval_min: '5',
      probe_target: '1.1.1.1',
      speed_backend: 'auto',
      iperf_server: '',
      speed_cron: 'off'
    },
    [`bw_${DEVICES[2]!.mac.replace(/:/g, '').toLowerCase()}`]: {
      '.type': 'bw_limit',
      mac: DEVICES[2]!.mac,
      ip: DEVICES[2]!.ip,
      name: DEVICES[2]!.name,
      enabled: '1',
      down_mbps: '25',
      up_mbps: '10'
    }
  },
  adblock: { global: { '.type': 'adblock', adb_enabled: '1' } },
  banip: { global: { '.type': 'banip', ban_enabled: '0' } },
  vnstat: { '@vnstat[0]': { '.type': 'vnstat', enabled: '1', interface: ['eth1'] } },
  usteer: {
    '@usteer[0]': {
      '.type': 'usteer',
      network: 'lan',
      syslog: '1',
      local_mode: '0',
      ipv6: '0',
      debug_level: '2',
      assoc_steering: '0',
      load_balancing_threshold: '1',
      band_steering_threshold: '5',
      band_steering_min_snr: '-65',
      signal_diff_threshold: '8',
      roam_scan_snr: '-65',
      roam_trigger_snr: '-70',
      min_snr: '0',
      min_snr_kick_delay: '0'
    }
  }
};

const MOCK_STAGED_UCI: Record<string, Record<string, MockSection>> = structuredClone(MOCK_UCI);
const MOCK_STAGED_CHANGES: Record<string, string[][]> = {};

// Undo history (U-TD2): two demo entries, then real entries for every apply made in the demo.
const mockHistory = createMockHistory(() => MOCK_UCI);
{
  const t = Math.floor(Date.now() / 1000);
  const withChange = (cfg: string, sec: string, values: MockSection) => {
    const copy = structuredClone(MOCK_UCI[cfg]!);
    copy[sec] = { ...copy[sec], ...values };
    return uciFileText(copy);
  };
  mockHistory.seed({
    ts: t - 3 * 86400, user: 'root', page: 'Wi-Fi', kind: 'flux',
    configs: [{ name: 'wireless', before: withChange('wireless', 'default_radio0', { ssid: 'Home' }), after: uciFileText(MOCK_UCI.wireless!) }]
  });
  mockHistory.seed({
    ts: t - 26 * 3600, user: '', page: '', kind: 'outside',
    configs: [{ name: 'dhcp', before: withChange('dhcp', 'lan', { leasetime: '24h' }), after: uciFileText(MOCK_UCI.dhcp!) }]
  });
}

let mockCpuBusy = 0, mockCpuIdle = 0;
let rxCounter = 42_000_000, txCounter = 18_000_000;
// Time-based demo WAN counters: rates follow a smooth random walk, so the computed throughput
// is the same no matter how many screens poll the counters (and how often).
let mockCounterAt = Date.now();
let mockDownMbps = 38, mockUpMbps = 9;
// Demo only: ?v6=56 (default), 60, 62, 64 or none is the IPv6 range of the provider.
const MOCK_V6 = (typeof location !== 'undefined' && new URLSearchParams(location.search).get('v6')) || '56';
/**
 * Shares the range out as netifd 25.12.7 does (scripts/test/net-ipv6-checks.sh): higher ip6weight first, then the
 * bigger wish; a wish that does not fit gets the biggest part that is left, or nothing.
 */
function mockIpv6(): Record<string, unknown>[] {
  const net = (MOCK_UCI.network ?? {}) as Record<string, Record<string, unknown>>;
  if (net.wan6?.disabled === '1') return [];
  const size = MOCK_V6 === 'none' ? 0 : Number(MOCK_V6);
  const asks = ['lan', 'guest', 'iot']
    .filter((id) => net[id])
    .map((id) => ({ id, want: Number(net[id]?.ip6assign ?? (id === 'lan' ? 60 : 0)), weight: Number(net[id]?.ip6weight ?? 0), local: String(net[id]?.ip6class ?? '') === 'local' }))
    .filter((a) => a.want)
    .sort((a, b) => b.weight - a.weight || a.want - b.want);
  const share = (base: string, bits: number, skip: (a: (typeof asks)[number]) => boolean) => {
    const out: Record<string, { address: string; mask: number }> = {};
    let next = 0;
    for (const a of asks.filter((x) => !skip(x)))
      for (let mask = Math.max(a.want, bits); mask <= 64; mask++) {
        const span = 2 ** (64 - mask);
        const at = Math.ceil(next / span) * span;
        if (at + span > 2 ** (64 - bits)) continue;
        out[a.id] = { address: `${base}:${(0x100 + at).toString(16)}::`, mask };
        next = at + span;
        break;
      }
    return out;
  };
  const wide = size ? share('2001:db8:0', size, (a) => a.local) : {};
  const own = share('fd12:3456:789a', 48, () => false);
  return [
    {
      interface: 'wan6', up: size > 0, proto: 'dhcpv6', l3_device: 'eth1', device: 'eth1', uptime: UPTIME,
      'ipv6-prefix': size ? [{ address: '2001:db8:0:100::', mask: size, class: 'wan6', assigned: wide }] : []
    },
    ...['guest', 'iot'].filter((id) => net[id]?.['.type'] === 'interface').map((id) => ({
      interface: id, up: true, proto: 'static', l3_device: `br-${id}`, device: `br-${id}`, uptime: UPTIME,
      'ipv4-address': net[id]?.ipaddr ? [{ address: String(net[id]?.ipaddr).split('/')[0], mask: 24 }] : [],
      'ipv6-prefix-assignment': [wide[id], own[id]].filter(Boolean)
    }))
  ];
}

function advanceMockCounters(): void {
  const now = Date.now();
  const dt = Math.min(10, Math.max(0, (now - mockCounterAt) / 1000));
  mockCounterAt = now;
  if (dt <= 0) return;
  mockDownMbps = Math.min(240, Math.max(2, mockDownMbps + (Math.random() - 0.5) * 24 * dt));
  mockUpMbps = Math.min(60, Math.max(0.5, mockUpMbps + (Math.random() - 0.5) * 7 * dt));
  rxCounter += Math.round((mockDownMbps * 1e6 / 8) * dt);
  txCounter += Math.round((mockUpMbps * 1e6 / 8) * dt);
}
let mockFluxVersion = '0.1.0-r1';
// Non-Flux packages with feed updates (U-PKG-UPDATES), shaped like real 25.12 `apk` output.
// `pulls` = what `apk add --simulate --upgrade` also touches.
interface MockPkg { cur: string; next: string; origin: string; pulls?: string[] }
function mockPkgSet(extra: Record<string, MockPkg> = {}): Record<string, MockPkg> {
  return {
    'ddns-scripts': { cur: '2.8.2-r40', next: '2.8.7-r3', origin: 'feeds/packages/net/ddns-scripts' },
    pbr: { cur: '1.2.3-r1', next: '1.2.4-r4', origin: 'feeds/packages/net/pbr' },
    'luci-base': { cur: '26.288.56989~75a306d', next: '26.354.63118~5387366', origin: 'feeds/luci/modules/luci-base', pulls: ['libubox20260213'] },
    busybox: { cur: '1.37.0-r6', next: '1.37.0-r8', origin: 'feeds/base/utils/busybox' },
    libubox20260213: { cur: '2026.06.19~7dd12784-r1', next: '2026.11.02~ff13b89e-r1', origin: 'feeds/base/libs/libubox' },
    'kmod-wireguard': { cur: '6.12.112-r1', next: '6.12.112-r1', origin: 'feeds/base/kernel/linux' },
    ...extra
  };
}
const mockGwPkgs = mockPkgSet();
/** `apk` lines for non-Flux packages: installed / upgradable / simulate / add --upgrade. */
function mockApkPkgs(pkgs: Record<string, MockPkg>, args: string[]): { code: number; stdout: string } | null {
  const line = (n: string, v: string, o: string) => `${n}-${v} x86_64 {${o}} (GPL-2.0)`;
  if (args.includes('--upgradable')) {
    return { code: 0, stdout: Object.entries(pkgs).filter(([, p]) => p.cur !== p.next).map(([n, p]) => `${line(n, p.next, p.origin)} [upgradable from: ${n}-${p.cur}]\n`).join('') };
  }
  const name = args[args.length - 1] ?? '';
  const pkg = pkgs[name];
  if (args[0] === 'add' && args.includes('--upgrade') && pkg) {
    const all = [...(pkg.pulls ?? []), name];
    if (args.includes('--simulate')) {
      return { code: 0, stdout: all.map((n, i) => `(${i + 1}/${all.length}) Upgrading ${n} (old -> new)\n`).join('') + 'OK: 12.7 MiB in 144 packages\n' };
    }
    pkg.cur = pkg.next;
    return { code: 0, stdout: `(1/1) Upgrading ${name}\nOK: 12.7 MiB in 144 packages\n` };
  }
  if (args[0] === 'list' && (args[1] === '--installed' || args[1] === '-I')) {
    return { code: 0, stdout: Object.entries(pkgs).map(([n, p]) => `${line(n, p.cur, p.origin)} [installed]\n`).join('') };
  }
  return null;
}
let mockAddSeq = 1;
let mockWanEvents = [
  { ts: now - 172800, iface: 'probe', action: 'down', ip: '1.1.1.1', durationSec: 0, latencyMs: 0, anyWanUp: 0, source: 'probe' },
  { ts: now - 172605, iface: 'probe', action: 'up', ip: '1.1.1.1', durationSec: 195, latencyMs: 12.4, anyWanUp: 1, source: 'probe' },
  { ts: now - 64800, iface: 'wan', action: 'down', ip: '', durationSec: 0, anyWanUp: 0, source: 'hotplug' },
  { ts: now - 64758, iface: 'wan', action: 'up', ip: MOCK_WAN_IP, durationSec: 42, anyWanUp: 1, source: 'hotplug' }
];
let mockSpeedResults = [
  { ts: now - 259200, backend: 'netperf', server: 'netperf.bufferbloat.net', downMbps: 241.6, upMbps: 49.8, pingMs: 12.8, loadedPingMs: 21.4 },
  { ts: now - 172800, backend: 'netperf', server: 'netperf.bufferbloat.net', downMbps: 236.2, upMbps: 47.5, pingMs: 13.4, loadedPingMs: 23.1 },
  { ts: now - 86400, backend: 'netperf', server: 'netperf.bufferbloat.net', downMbps: 258.4, upMbps: 53.2, pingMs: 11.9, loadedPingMs: 18.7 },
  { ts: now - 7200, backend: 'netperf', server: 'netperf.bufferbloat.net', downMbps: 264.1, upMbps: 54.6, pingMs: 11.2, loadedPingMs: 17.5 }
];
let mockRouterClockOffsetSec = 0;
/** "Ready to adopt" demo routers (U-TD13): standalone Flux routers on the LAN. */
const MOCK_READY_NODES = [
  { ip: '192.168.1.40', mac: '02:11:22:33:44:40', name: 'study-router', version: '0.2.1', https: true, prepared: true },
  { ip: '192.168.1.41', mac: '02:11:22:33:44:41', name: 'garage-router', version: '0.2.0', https: false, prepared: false }
];
const mockAdoptedReady = new Set<string>();
// Alerts (U-TD6a): write-only channel secrets, like the rpcd helper (state flags only, never the values).
let mockAlerts = { ntfyUrl: 'https://ntfy.sh', ntfy: true, ntfyToken: false, tg: false };
// flux.snapshot parity (U-TD7b): same reply shapes as openwrt/files/usr/libexec/rpcd/flux.snapshot.
const mockSnapFiles = { '/etc/config/system': "config system 'cfg01'\n\toption hostname 'OpenWrt'\n" };
let mockUsbCopies: string[] = [];
let mockSnaps: { id: string; ts: number; label: string; reason: string; hash: string; bytes: number; files: string[] }[] = [
  { id: '1797600000-1', ts: 1797600000, label: 'Before upgrade', reason: 'pre-upgrade', hash: 'a1', bytes: 18_432, files: Object.keys(mockSnapFiles) }
];
let mockMeshSnapshotSaved = true;
let mockMesh = {
  mesh_id: 'flux',
  role: 'controller',
  backhaul: 'wired',
  mode: 'adopt',
  roaming: true,
  gateway_ip: '192.168.1.1',
  profile_rev: '',
  join_id: 'demo00000001'
};
// Demo only: ?meshrole=adopt or ?meshrole=monitor opens the demo as an AP of the Gateway at .1.
const MOCK_START_ROLE = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('meshrole') : null;
if (MOCK_START_ROLE === 'adopt' || MOCK_START_ROLE === 'monitor') mockMesh = { ...mockMesh, role: 'agent', mode: MOCK_START_ROLE };
// An Adopted AP carries the Gateway's Guest and IoT networks (ap-nets.uc writes these sections); ?nets=none: it has none.
const MOCK_AP_NETS = MOCK_START_ROLE === 'adopt' && new URLSearchParams(location.search).get('nets') !== 'none';
if (MOCK_AP_NETS && MOCK_UCI.wireless) {
  const net = (id: string, device: string, ssid: string, encryption: string, key: string): MockSection => ({ '.type': 'wifi-iface', device, mode: 'ap', network: `flux_net_${id}`, ssid, encryption, key });
  for (const r of ['radio0', 'radio1']) MOCK_UCI.wireless[`flux_net_guest_${r}`] = net('guest', r, 'Home-Guest', 'sae-mixed', 'GuestPass1!');
  MOCK_UCI.wireless.flux_net_iot_radio1 = net('iot', 'radio1', 'Home-IoT', 'psk2', 'IotPass12!');
}
// Demo only: ?meshrole=standalone opens the demo as a router that is in no mesh yet (Join an existing mesh).
if (MOCK_START_ROLE === 'standalone') mockMesh = { ...mockMesh, role: 'standalone', mode: '' };
// Demo only: ?meshrole=monitor&dhcpoff=1 is a Monitored AP whose own DHCP is off (HW-57, as a wired AP in the lab).
if (MOCK_START_ROLE === 'monitor' && new URLSearchParams(location.search).get('dhcpoff') === '1' && MOCK_UCI.dhcp?.lan) {
  MOCK_UCI.dhcp.lan = { ...MOCK_UCI.dhcp.lan, ignore: '1' };
}

// Demo only: ?wifi=factory is Wi-Fi as OpenWrt first writes it (off, open, no country); ?wifi=off is set up but off.
const MOCK_START_WIFI = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('wifi') : null;
if (MOCK_UCI.wireless && (MOCK_START_WIFI === 'factory' || MOCK_START_WIFI === 'off')) {
  for (const [id, s] of Object.entries(MOCK_UCI.wireless)) {
    if (id.startsWith('flux_bh')) delete MOCK_UCI.wireless[id];
    else if (s['.type'] === 'wifi-iface') {
      s.disabled = '1';
      if (MOCK_START_WIFI === 'factory') {
        s.ssid = 'OpenWrt';
        s.encryption = s.device === 'radio2' ? 'owe' : 'none';
        delete s.key;
      }
    } else if (MOCK_START_WIFI === 'factory') delete s.country;
  }
}

function currentMockSsids(): JoinV3Ssid[] {
  const w = withoutRouterLinks(MOCK_UCI.wireless ?? {});
  const devBand: Record<string, string> = {};
  for (const [id, sec] of Object.entries(w)) {
    if (sec?.['.type'] === 'wifi-device') devBand[id] = inferMeshRadioBand(sec);
  }
  const out: JoinV3Ssid[] = [];
  const seen = new Set<string>();
  for (const s of Object.values(w)) {
    if (s?.['.type'] !== 'wifi-iface' || (s.mode && s.mode !== 'ap')) continue;
    const net = String(s.network || 'lan');
    if (net !== 'lan') continue;
    if (s.disabled === '1') continue;
    const ssid = String(s.ssid || '');
    if (!ssid) continue;
    const enc = String(s.encryption || 'sae-mixed');
    const key = enc === 'none' || enc === 'owe' ? '' : String(s.key || '');
    const band = devBand[String(s.device || '')] || '';
    const sig = `${band}|${ssid}|${enc}|${key}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({
      ssid,
      enc,
      key,
      band,
      hidden: s.hidden === '1',
      isolate: s.isolate === '1',
      roaming: s.ieee80211r === '1',
      ...(s.ieee80211r === '1' ? { mdomain: String(s.mobility_domain ?? '') } : {}),
      ...macFilterOf(s)
    });
  }
  return out;
}

/** Guest and IoT Wi-Fi shared with the access points, as flux.mesh puts them into the revision. */
function currentMockNets(): SharedNet[] {
  const w = withoutRouterLinks(MOCK_UCI.wireless ?? {}) as Record<string, UciSection>;
  const radios = Object.entries(w).filter(([, s]) => s['.type'] === 'wifi-device');
  return sharedNets(
    (MOCK_UCI.network ?? {}) as Record<string, UciSection>,
    w,
    Object.fromEntries(radios.map(([id, s]) => [id, inferMeshRadioBand(s)])),
    new Set(radios.filter(([, s]) => s.disabled === '1').map(([id]) => id))
  );
}

function buildMockJoinPayload(): JoinV3Payload {
  const w = withoutRouterLinks(MOCK_UCI.wireless ?? {});
  const firstDev = Object.values(w).find((v) => v?.['.type'] === 'wifi-device');
  const country = String(firstDev?.country || 'US').toUpperCase();
  const sys = MOCK_UCI.system?.['@system[0]'] ?? {};
  const ssids = currentMockSsids();
  const profile_rev = computeProfileRev(country, ssids, undefined, currentMockNets());
  return {
    v: 5,
    mesh_id: mockMesh.mesh_id || 'flux',
    main_ip: String(MOCK_UCI.network?.lan?.ipaddr || '192.168.1.1').split('/')[0]!,
    mask: String(MOCK_UCI.network?.lan?.netmask || '255.255.255.0'),
    gw_ip: String(MOCK_UCI.network?.lan?.ipaddr || '192.168.1.1').split('/')[0]!,
    country,
    zonename: String(sys.zonename || 'UTC'),
    timezone: String(sys.timezone || 'UTC'),
    ntp_server_ready: String(MOCK_UCI.system?.ntp?.enable_server || '1') === '1',
    profile_rev,
    used_ips: ['192.168.1.1', '192.168.1.2', '192.168.1.3'],
    ssids,
    iat: Math.floor(Date.now() / 1000) + mockRouterClockOffsetSec,
    nonce: 'demo000011112222'
  };
}
/** What auto-channel.uc leaves behind: a busy 2.4 GHz radio (with a better channel) and a quiet 5 GHz one. */
function mockAutoChannel(better: number, ch5: unknown = 36, ch24: unknown = 6): string {
  const at = Math.floor(Date.now() / 1000) - 300;
  const radio = (band: string, channel: number, samples: number[]) => ({ band, channel, fixed: '', samples });
  return JSON.stringify({
    v: 1,
    checked: at,
    radios: {
      radio1: { ...radio('24', Number(ch24), better ? [61, 58, 64, 66] : [18, 22, 15, 19]), ...(better ? { better: { from: Number(ch24), ch: better, at } } : {}) },
      radio0: radio('5', Number(ch5), [4, 6, 3, 5])
    }
  });
}

/** Nobody chose a light: the demo's status LED has a rule (blue:status), so nothing is picked, as on a router. */
function mockNetLedLight(s: MockSection | undefined): Record<string, unknown> {
  const style = s?.style ?? 'colour';
  const colours = {
    online: s?.colour_online ?? 'green',
    nonet: s?.colour_nonet ?? 'blue',
    down: s?.colour_down ?? 'red'
  };
  return { shows: !s?.main ? '' : s.dark === '1' ? 'dark' : style, style, main: s?.main ?? null, gateway: null, colours };
}
/** What net-led.uc writes while the internet status light is on; no file while it is off. */
function mockNetLed(s: MockSection | undefined): string {
  if (s?.enabled === '0') throw Object.assign(new Error('NOT_FOUND'), { code: 4 });
  const at = Math.floor(Date.now() / 1000);
  return JSON.stringify({ state: 'online', since: at - 900, checked: at, ...mockNetLedLight(s) });
}

const MOCK_FILES: Record<string, string> = {
  '/etc/nftables.d/flux-bw.nft': [
    '# Managed by Flux — per-device bandwidth limits. Do not edit manually.',
    'chain flux_bw_forward {',
    '\ttype filter hook forward priority 1; policy accept;',
    `\tip daddr ${DEVICES[2]!.ip} limit rate over 3125 kbytes/second burst 313 kbytes drop`,
    `\tether saddr ${DEVICES[2]!.mac.toLowerCase()} limit rate over 1250 kbytes/second burst 125 kbytes drop`,
    '}',
    ''
  ].join('\n')
};

// ---- Mock radios: everything derives from MOCK_UCI.wireless so SSIDs created in the UI show up ----
function mockRadioIds(): string[] {
  return Object.entries(MOCK_UCI.wireless ?? {}).filter(([, v]) => v?.['.type'] === 'wifi-device').map(([k]) => k);
}
/** As rpcd: the named sections come first, in that order. */
function mockOrder(all: Record<string, unknown>, sections: unknown) {
  const first = (Array.isArray(sections) ? sections.map(String) : []).filter((id) => id in all);
  for (const id of [...first, ...Object.keys(all).filter((x) => !first.includes(x))]) {
    const s = all[id];
    delete all[id];
    all[id] = s;
  }
}
const mockTxpowerList = (device: unknown) => ({
  results: [
    { dbm: 0, mw: 1, active: false },
    { dbm: 5, mw: 3, active: false },
    { dbm: 10, mw: 10, active: false },
    { dbm: 14, mw: 25, active: false },
    { dbm: 17, mw: 50, active: false },
    { dbm: 20, mw: 100, active: true },
    ...(mockBandOf(mockRadioOf(device)) !== '2g' ? [{ dbm: 23, mw: 199, active: false }] : [])
  ]
});
/** 'phy2-ap1' | 'phy2' | 'radio2' -> 'radio2' (phy index == radio index in the demo). */
function mockRadioOf(device: unknown): string {
  const d = String(device ?? '');
  const m = d.match(/^(?:phy|radio)(\d+)/);
  return m ? `radio${m[1]}` : 'radio0';
}
function mockBandOf(radio: string): '2g' | '5g' | '6g' {
  const b = String(MOCK_UCI.wireless?.[radio]?.band || '5g');
  return b === '2g' || b === '6g' ? b : '5g';
}
interface MockRadioStatus {
  up: boolean;
  config: { band: string; channel: number; htmode: MockSection[string] };
  interfaces: Array<{ section: string; ifname: string; config: Record<string, unknown> }>;
}
function mockWirelessStatus(): Record<string, MockRadioStatus> {
  const out: Record<string, MockRadioStatus> = {};
  for (const radio of mockRadioIds()) {
    // mockRadioIds() only yields radios found in MOCK_UCI.wireless.
    const dev = MOCK_UCI.wireless?.[radio];
    if (!dev) continue;
    const idx = radio.replace(/^radio/, '');
    let k = 0;
    const interfaces = Object.entries(MOCK_UCI.wireless!)
      .filter(([, v]) => v?.['.type'] === 'wifi-iface' && v.device === radio && String(v.disabled ?? '0') !== '1')
      .map(([section, v]) => ({
        section,
        ifname: `phy${idx}-ap${k++}`,
        config: { mode: v.mode || 'ap', ssid: v.ssid, network: Array.isArray(v.network) ? v.network : [v.network || 'lan'] }
      }));
    out[radio] = {
      up: String(dev.disabled ?? '0') !== '1',
      config: { band: mockBandOf(radio), channel: Number(dev.channel) || 0, htmode: dev.htmode },
      interfaces
    };
  }
  return out;
}
const MOCK_FREQ: Record<'2g' | '5g' | '6g', { channel: number; mhz: number; restricted: boolean }[]> = {
  '2g': [1, 6, 11].map((c) => ({ channel: c, mhz: 2407 + c * 5, restricted: false })),
  '5g': [36, 40, 44, 48, 149, 153, 157, 161].map((c) => ({ channel: c, mhz: 5000 + c * 5, restricted: false })),
  '6g': [1, 5, 21, 37, 53, 69, 85, 101].map((c) => ({ channel: c, mhz: 5950 + c * 5, restricted: false }))
};
const MOCK_HTMODES: Record<'2g' | '5g' | '6g', string[]> = {
  '2g': ['HT20', 'HT40', 'HE20', 'HE40'],
  '5g': ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'HE20', 'HE40', 'HE80', 'HE160'],
  '6g': ['HE20', 'HE40', 'HE80', 'HE160']
};

/**
 * Fault injection for UI state testing (Phase 5, U-X5), mock builds only: set
 * `window.__fluxMockFault = { match: 'uci\\.get', code: 4, delayMs: 20000 }` in the page.
 * `match` is a RegExp on "object.method" (default: every call except session). `code` makes the call
 * fail with that ubus status; `delayMs` slows it (loading states, timeouts).
 */
export interface MockFault {
  match?: string;
  code?: number;
  message?: string;
  delayMs?: number;
}
export class MockFaultError extends Error {
  constructor(public code: number, message: string) {
    super(message);
    this.name = 'MockFaultError';
  }
}
export function activeMockFault(object: string, method: string): MockFault | null {
  const f = (globalThis as { __fluxMockFault?: MockFault | null }).__fluxMockFault;
  if (!f || object === 'session') return null;
  if (f.match && !new RegExp(f.match).test(`${object}.${method}`)) return null;
  return f;
}

export function mockCall(object: string, method: string, params: Record<string, unknown>): unknown {
  const fault = activeMockFault(object, method);
  if (fault?.code !== undefined) throw new MockFaultError(fault.code, fault.message ?? `Injected fault (${object}.${method})`);
  if (object === '__list__') {
    return {
      session: {}, uci: {}, system: {}, file: {}, rc: {}, luci: {}, 'luci-rpc': {},
      'network.interface': {}, 'network.device': {}, 'network.wireless': {},
      iwinfo: {}, log: {}, 'rpc-sys': {}, 'hostapd.phy0-ap0': {}, 'hostapd.phy1-ap0': {}, 'hostapd.phy2-ap0': {},
      'flux.monitor': {}, 'flux.history': {}, 'flux.mesh': {}, 'flux.ap': {}, usteer: {}, umdns: {}
    };
  }
  if (object.startsWith('network.interface.') && (method === 'up' || method === 'down' || method === 'status')) {
    return method === 'status' ? { up: true } : {};
  }
  const key = `${object}.${method}`;
  switch (key) {
    case 'luci.setPassword':
      return { result: true };
    case 'rpc-sys.upgrade_test':
      return { code: 0, stdout: '' };
    case 'session.login':
      return {
        ubus_rpc_session: 'mocksession0000000000000000000000',
        timeout: 1800,
        expires: 1800,
        acls: { 'access-group': { flux: ['read', 'write'] } },
        data: { username: String(params.username ?? 'root') }
      };
    case 'session.access':
    case 'session.destroy':
      return {};
    case 'session.get':
      return { values: { username: 'root' } };
    case 'system.board':
      return {
        model: 'Flux Demo Router (mock)',
        board_name: 'generic/demo',
        hostname: String(MOCK_UCI.system?.['@system[0]']?.hostname || 'flux-demo'),
        release: { distribution: 'OpenWrt', version: '25.12.6', target: 'mediatek/filogic', description: 'OpenWrt 25.12.6 (mock)', builddate: '1792273538' }
      };
    case 'system.info': {
      const total = 512 * 1024 * 1024;
      const free = Math.round(total * 0.42);
      return {
        localtime: Math.floor(Date.now() / 1000) + mockRouterClockOffsetSec,
        unixtime: Math.floor(Date.now() / 1000) + mockRouterClockOffsetSec,
        uptime: UPTIME + (Math.floor(Date.now() / 1000) - now),
        load: [28000, 24000, 19000],
        memory: { total, free, available: free },
        root: { total: 128 * 1024, free: 96 * 1024, used: 32 * 1024, avail: 92 * 1024 },
        tmp: { total: 245 * 1024, free: 231 * 1024, used: 14 * 1024, avail: 231 * 1024 }
      };
    }
    case 'flux.config.get': {
      const cfg = String(params.config || '');
      if (!isSecretConfig(cfg)) return { ok: false, error: 'forbidden' };
      const tbl = (MOCK_STAGED_CHANGES[cfg]?.length ? MOCK_STAGED_UCI[cfg] : MOCK_UCI[cfg]) ?? {};
      const strip = (s: MockSection) => hideSecrets(cfg, s);
      const sec = params.section ? String(params.section) : '';
      const opt = params.option ? String(params.option) : '';
      if (sec) {
        if (!tbl[sec]) return { ok: false, error: 'not_found' };
        if (opt) return SECRET_UCI_OPTIONS[cfg]?.includes(opt) ? { ok: false, error: 'forbidden' } : { value: tbl[sec][opt] };
        return { values: strip(tbl[sec]) };
      }
      return { values: Object.fromEntries(Object.entries(tbl).map(([k, s]) => [k, strip(s)])) };
    }
    case 'flux.config.changes': {
      const cfg = params.config ? String(params.config) : '';
      const out: Record<string, unknown[][]> = {};
      for (const name of cfg ? [cfg] : Object.keys(SECRET_UCI_OPTIONS)) {
        if (!isSecretConfig(name)) return { ok: false, error: 'forbidden' };
        const ops = MOCK_STAGED_CHANGES[name] ?? [];
        if (ops.length) out[name] = maskSecretChanges(name, ops);
      }
      return { changes: out };
    }
    case 'flux.ddns.status': {
      const services: Record<string, { state: string; lastIp: string; lastUpdate: string; error: string }> = {};
      for (const [id, s] of Object.entries(MOCK_UCI.ddns ?? {})) {
        if (s?.['.type'] !== 'service') continue;
        const on = String(s.enabled ?? '0') === '1';
        services[id] = on
          ? { state: 'ok', lastIp: '203.0.113.10', lastUpdate: String(Math.floor(Date.now() / 1000) - 120), error: '' }
          : { state: 'paused', lastIp: '', lastUpdate: '', error: '' };
      }
      return { ok: true, services };
    }
    case 'uci.get': {
      const cfg = String(params.config || '');
      const sec = params.section ? String(params.section) : '';
      // As rpcd: the session that staged a change reads it back before it is applied (25.12.7).
      const tbl = (MOCK_STAGED_CHANGES[cfg]?.length ? MOCK_STAGED_UCI[cfg] : MOCK_UCI[cfg]) ?? {};
      if (sec) return { values: tbl[sec] ?? {} };
      return { values: tbl };
    }
    case 'uci.changes': {
      return { changes: MOCK_STAGED_CHANGES };
    }
    case 'uci.set': {
      const { config, section, values } = (params ?? {}) as { config?: unknown; section?: unknown; values?: unknown };
      const cfg = String(config || '');
      const sec = String(section || '');
      const vals = (values ?? {}) as MockSection;
      // Real rpcd (verified 25.12.7) refuses an empty list.
      if (Object.values(vals).some((v) => Array.isArray(v) && !v.length)) throw Object.assign(new Error('INVALID_ARGUMENT'), { code: 2 });
      const tgt = (MOCK_STAGED_UCI[cfg] ??= {});
      tgt[sec] = { ...(tgt[sec] ?? {}), ...vals };
      for (const [k, v] of Object.entries(vals)) {
        (MOCK_STAGED_CHANGES[cfg] ??= []).push(['set', sec, k, Array.isArray(v) ? v.join(' ') : String(v)]);
      }
      return {};
    }
    case 'uci.add': {
      const { config, type, name, values } = (params ?? {}) as { config?: unknown; type?: unknown; name?: unknown; values?: unknown };
      const cfg = String(config || '');
      const sec = name ? String(name) : `cfg_${mockAddSeq++}`;
      const vals = (values ?? {}) as MockSection;
      const tgt = (MOCK_STAGED_UCI[cfg] ??= {});
      tgt[sec] = { '.type': String(type ?? ''), ...vals };
      (MOCK_STAGED_CHANGES[cfg] ??= []).push(['add', sec, String(type ?? '')]);
      return { section: sec };
    }
    case 'uci.delete': {
      const { config, section, option } = (params ?? {}) as { config?: unknown; section?: unknown; option?: unknown };
      const cfg = String(config || '');
      const sec = String(section || '');
      const tgt = MOCK_STAGED_UCI[cfg];
      const tsec = tgt?.[sec];
      if (!tgt || !tsec) {
        throw Object.assign(new Error('NOT_FOUND'), { code: 4 });
      }
      if (option) {
        const opt = String(option);
        if (!(opt in tsec)) {
          throw Object.assign(new Error('NOT_FOUND'), { code: 4 });
        }
        delete tsec[opt];
      } else {
        delete tgt[sec];
      }
      (MOCK_STAGED_CHANGES[cfg] ??= []).push(['remove', sec, ...(option ? [String(option)] : [])]);
      return {};
    }
    case 'uci.apply': {
      const hasChanges = Object.values(MOCK_STAGED_CHANGES).some((ops) => Array.isArray(ops) && ops.length > 0);
      if (!hasChanges) {
        throw Object.assign(new Error('NO_DATA'), { code: 5 });
      }
      Object.assign(MOCK_UCI, structuredClone(MOCK_STAGED_UCI));
      for (const k of Object.keys(MOCK_STAGED_CHANGES)) delete MOCK_STAGED_CHANGES[k];
      return {};
    }
    case 'uci.commit': {
      const cfg = String(params.config || '');
      if (MOCK_STAGED_UCI[cfg]) MOCK_UCI[cfg] = structuredClone(MOCK_STAGED_UCI[cfg]);
      delete MOCK_STAGED_CHANGES[cfg];
      return {};
    }
    case 'uci.confirm':
    case 'uci.rollback':
      return {};
    case 'uci.revert': {
      const { config } = (params ?? {}) as { config?: unknown };
      const cfg = String(config || '');
      if (cfg && MOCK_UCI[cfg]) {
        MOCK_STAGED_UCI[cfg] = structuredClone(MOCK_UCI[cfg]);
        delete MOCK_STAGED_CHANGES[cfg];
      }
      return {};
    }
    case 'uci.order': {
      const all = MOCK_STAGED_UCI[String(params?.config || '')];
      if (all) mockOrder(all, params?.sections);
      return {};
    }
    case 'uci.rename':
      return {};
    // HW-34: the demo router has WireGuard installed and loaded by netifd.
    case 'network.get_proto_handlers':
      return { static: {}, dhcp: {}, dhcpv6: {}, pppoe: {}, wireguard: {} };
    case 'network.interface.dump':
      return {
        interface: [
          {
            interface: 'wan', up: true, proto: 'dhcp', l3_device: 'eth1', device: 'eth1', uptime: UPTIME,
            'ipv4-address': [{ address: MOCK_WAN_IP, mask: 24 }],
            'dns-server': ['1.1.1.1', '8.8.8.8'],
            route: [{ target: '0.0.0.0', mask: 0, nexthop: MOCK_WAN_GW }]
          },
          {
            interface: 'lan', up: true, proto: 'static', l3_device: 'br-lan', device: 'br-lan', uptime: UPTIME,
            'ipv4-address': [{ address: '192.168.1.1', mask: 24 }]
          },
          ...mockIpv6(),
          { interface: 'loopback', up: true, proto: 'static', l3_device: 'lo', device: 'lo', uptime: UPTIME }
        ]
      };
    case 'network.device.status': {
      advanceMockCounters();
      const all: Record<string, Record<string, unknown>> = {
        eth0: { macaddr: '02:00:00:00:00:01', up: true, carrier: true, statistics: { rx_bytes: 0, tx_bytes: 0 } },
        eth1: { macaddr: '02:00:00:00:00:02', up: true, carrier: true, speed: '1000', statistics: { rx_bytes: rxCounter, tx_bytes: txCounter } },
        lan1: { macaddr: '02:00:00:00:00:11', devtype: 'dsa', conduit: 'eth0', up: true, carrier: true, speed: '1000', statistics: { rx_bytes: 12_000_000 + rxCounter, tx_bytes: 28_000_000 + txCounter } },
        lan2: { macaddr: '02:00:00:00:00:12', devtype: 'dsa', conduit: 'eth0', up: true, carrier: true, speed: '2500', statistics: { rx_bytes: 8_000_000 + Math.round(rxCounter * 0.4), tx_bytes: 14_000_000 + txCounter } },
        lan3: { macaddr: '02:00:00:00:00:13', devtype: 'dsa', conduit: 'eth0', up: false, carrier: false, statistics: { rx_bytes: 0, tx_bytes: 0 } },
        lan4: { macaddr: '02:00:00:00:00:14', devtype: 'dsa', conduit: 'eth0', up: true, carrier: true, speed: '100', statistics: { rx_bytes: 4_000_000 + Math.round(rxCounter * 0.1), tx_bytes: 9_000_000 } },
        'br-lan': { macaddr: '02:00:00:00:00:01', type: 'bridge', 'bridge-members': ['lan1', 'lan2', 'lan3', 'lan4', 'phy0-ap0', 'phy1-ap0', 'phy2-ap0'], up: true, carrier: true, statistics: { rx_bytes: txCounter, tx_bytes: rxCounter } },
        'phy0-ap0': { macaddr: '02:00:00:00:00:03', up: true, carrier: true, statistics: { rx_bytes: 1_200_000, tx_bytes: 3_400_000 } },
        'phy1-ap0': { macaddr: '02:00:00:00:00:04', up: true, carrier: true, statistics: { rx_bytes: 900_000, tx_bytes: 2_100_000 } },
        'phy2-ap0': { macaddr: '02:00:00:00:00:05', up: true, carrier: true, statistics: { rx_bytes: 400_000, tx_bytes: 1_100_000 } }
      };
      // netifd: `status {name}` returns that single device object (NOT_FOUND when unknown).
      if (params.name != null) {
        const one = all[String(params.name)];
        if (!one) throw Object.assign(new Error('NOT_FOUND'), { code: 4 });
        return one;
      }
      return all;
    }
    case 'luci-rpc.getBoardJSON':
      return {
        model: { id: 'flux,demo-dsa', name: 'Flux Demo Router' },
        network: {
          lan: { ports: ['lan1', 'lan2', 'lan3', 'lan4'], protocol: 'static' },
          wan: { device: 'eth1', protocol: 'dhcp' }
        }
      };
    case 'luci-rpc.getNetworkDevices':
      return {
        'br-lan': { up: true, link: { carrier: true } },
        lan1: { up: true, link: { carrier: true, speed: 1000 } },
        lan2: { up: true, link: { carrier: true, speed: 1000 } },
        lan3: { up: true, link: { carrier: false } },
        lan4: { up: true, link: { carrier: true, speed: 100 } },
        eth1: { up: true, link: { carrier: true, speed: 1000 } }
      };
    case 'flux.clients.get':
      return {
        available: true,
        neighbors: [
          { ip: MOCK_WAN_GW, mac: '02:99:88:77:66:55', dev: 'eth1', nud: 'reachable' },
          ...DEVICES.filter((d) => d.band === 'wired').map((d) => ({
            ip: d.ip, mac: d.mac, dev: 'br-lan', nud: 'reachable'
          })),
          ...DEVICES.filter((d) => d.band !== 'wired').map((d) => ({
            ip: d.ip, mac: d.mac, dev: 'br-lan', nud: 'reachable'
          }))
        ],
        fdb: [
          { mac: '02:00:00:00:00:01', dev: 'br-lan', master: '', local: true },
          ...DEVICES.filter((d) => d.band === 'wired').map((d, i) => ({
            mac: d.mac, dev: i === 0 ? 'lan1' : 'lan2', master: 'br-lan', local: false
          })),
          ...DEVICES.filter((d) => d.band !== 'wired').map((d) => ({
            mac: d.mac, dev: d.band === '5' ? 'phy0-ap0' : 'phy1-ap0', master: 'br-lan', local: false
          }))
        ]
      };
    case 'luci-rpc.getHostHints': {
      const out: Record<string, Record<string, unknown>> = {
        '02:00:00:00:00:01': { name: 'flux-demo.lan', ipv4: '192.168.1.1' },
        '02:99:88:77:66:55': { name: 'upstream-gw', ipv4: MOCK_WAN_GW }
      };
      for (const d of DEVICES) out[d.mac] = { name: d.name, ipv4: d.ip };
      out[V6_ONLY_DEVICE.mac] = { name: V6_ONLY_DEVICE.name, ipaddrs: [], ip6addrs: ['fe80::60', V6_ONLY_DEVICE.ip6] };
      return out;
    }
    case 'luci-rpc.getDHCPLeases':
      return {
        dhcp_leases: DEVICES.map((d) => ({ macaddr: d.mac, ipaddr: d.ip, hostname: d.name, expires: 43200 })),
        dhcp6_leases: [{
          macaddr: V6_ONLY_DEVICE.mac, hostname: V6_ONLY_DEVICE.name, duid: '00030001deadbe006001', iaid: '1',
          ip6addr: `${V6_ONLY_DEVICE.ip6}/128`, ip6addrs: [`${V6_ONLY_DEVICE.ip6}/128`], expires: 43200
        }]
      };
    case 'luci-rpc.getWirelessDevices':
    case 'network.wireless.status':
      return mockWirelessStatus();
    case 'iwinfo.devices':
      return { devices: Object.values(mockWirelessStatus()).flatMap((r) => r.interfaces.map((i) => i.ifname)) };
    case 'iwinfo.info': {
      const radio = mockRadioOf(params.device);
      const band = mockBandOf(radio);
      return {
        phy: radio.replace('radio', 'phy'),
        country: String(MOCK_UCI.wireless?.[radio]?.country || 'US'),
        txpower: 20,
        channel: Number(MOCK_UCI.wireless?.[radio]?.channel) || MOCK_FREQ[band][0]!.channel,
        hwmodes: band === '2g' ? ['b', 'g', 'n', 'ax'] : band === '6g' ? ['ax'] : ['a', 'n', 'ac', 'ax'],
        htmodes: MOCK_HTMODES[band],
        // Like hardware: what runs = the UCI htmode (the 20/40 fallback is not simulated).
        htmode: String(MOCK_UCI.wireless?.[radio]?.htmode || (band === '2g' ? 'HE20' : 'HE80'))
      };
    }
    case 'iwinfo.htmodes':
      return { htmodes: MOCK_HTMODES[mockBandOf(mockRadioOf(params.device))] };
    case 'iwinfo.hwmodes': {
      const band = mockBandOf(mockRadioOf(params.device));
      return { hwmodes: band === '2g' ? ['b', 'g', 'n', 'ax'] : band === '6g' ? ['ax'] : ['a', 'n', 'ac', 'ax'] };
    }
    case 'iwinfo.countrylist':
      return {
        results: [
          { iso3166: 'US', country: 'United States' },
          { iso3166: 'GB', country: 'United Kingdom' },
          { iso3166: 'DE', country: 'Germany' },
          { iso3166: 'IN', country: 'India' },
          { iso3166: 'JP', country: 'Japan' }
        ]
      };
    case 'iwinfo.txpowerlist':
      return mockTxpowerList(params.device);
    case 'iwinfo.assoclist': {
      const b = mockBandOf(mockRadioOf(params.device));
      const band = b === '2g' ? '24' : b === '6g' ? '6' : '5';
      const stations = [...DEVICES, V6_ONLY_DEVICE].filter((d) => d.band === band);
      return { results: stations.map((d) => ({ mac: d.mac, signal: d.dbm ?? -60 })) };
    }
    case 'iwinfo.scan':
      return {
        results: [
          { ssid: MOCK_HOSTILE ? MOCK_HOSTILE_PAYLOADS[0]! : 'Neighbor-5G', bssid: '11:22:33:44:55:66', channel: 36, signal: -64, encryption: { enabled: true, authentication: ['psk'] } },
          { ssid: 'CafeWiFi', bssid: '11:22:33:44:55:77', channel: 6, signal: -72, encryption: { enabled: true, authentication: ['sae', 'psk'] } },
          { ssid: 'MeshNextDoor', bssid: '11:22:33:44:55:88', channel: 1, signal: -78, encryption: { enabled: true, authentication: ['psk'] } }
        ]
      };
    case 'iwinfo.freqlist':
      return { results: MOCK_FREQ[mockBandOf(mockRadioOf(params.device))] };
    case 'rc.list':
      return {
        dnsmasq: { enabled: true, running: true },
        odhcpd: { enabled: true, running: true },
        firewall: { enabled: true, running: false },
        boot: { enabled: true, running: false },
        sysctl: { enabled: true, running: false },
        dropbear: { enabled: true, running: true },
        uhttpd: { enabled: true, running: true },
        sqm: { enabled: true, running: true },
        vnstat: { enabled: true, running: true },
        usteer: { enabled: true, running: true },
        umdns: { enabled: true, running: true }
      };
    case 'service.list':
      return {
        dnsmasq: { instances: { instance1: { running: true } } },
        odhcpd: { instances: { instance1: { running: true } } },
        firewall: { triggers: [] },
        dropbear: { instances: { instance1: { running: true } } },
        uhttpd: { instances: { instance1: { running: true } } },
        usteer: { instances: { instance1: { running: true } } },
        umdns: { instances: { instance1: { running: true } } },
        // HW-47: pbr opens its procd instance only while config.enabled=1 (one-shot command, not running).
        ...(MOCK_UCI.pbr?.config?.enabled === '1' ? { pbr: { data: { errors: [], gateways: [{ name: 'wan', default: true }] } } } : {})
      };
    case 'rc.init':
      return {};
    case 'luci.getUnixtime':
    case 'luci.getLocaltime':
      return { result: Math.floor(Date.now() / 1000) + mockRouterClockOffsetSec };
    case 'luci.setLocaltime': {
      const t = Number(params.localtime || 0);
      if (t > 0) mockRouterClockOffsetSec = t - Math.floor(Date.now() / 1000);
      return {};
    }
    case 'luci.getLEDs':
      return {
        'blue:status': { triggers: ['none', 'timer', 'heartbeat', 'default-on', 'netdev'], active_trigger: 'default-on', brightness: 255, max_brightness: 255 },
        'green:status': { triggers: ['none', 'timer', 'heartbeat', 'default-on', 'netdev'], active_trigger: 'none', brightness: 0, max_brightness: 255 },
        'mt76-phy0': { triggers: ['none', 'timer', 'heartbeat', 'default-on', 'phy0tpt', 'netdev'], active_trigger: 'phy0tpt', brightness: 1, max_brightness: 1 },
        'mt76-phy1': { triggers: ['none', 'timer', 'heartbeat', 'default-on', 'phy1tpt', 'netdev'], active_trigger: 'phy1tpt', brightness: 1, max_brightness: 1 },
        'red:status': { triggers: ['none', 'timer', 'heartbeat', 'default-on'], active_trigger: 'none', brightness: 0, max_brightness: 255 }
      };
    case 'log.read':
      return {
        log: [
          { time: Date.now() - 15000, priority: 6, source: 1, msg: 'daemon.info dnsmasq-dhcp[1234]: DHCPACK(br-lan) 192.168.1.101' },
          { time: Date.now() - 8000, priority: 4, source: 1, msg: 'kern.warn kernel: sample warning event' },
          ...(MOCK_HOSTILE ? MOCK_HOSTILE_PAYLOADS.map((m, i) => ({ time: Date.now() - 4000 + i, priority: 3, source: 1, msg: `daemon.err x: ${m}` })) : [])
        ]
      };
    case 'file.list':
      // ddns-scripts provider files (HW-38); other directories are empty in the demo.
      return String(params.path) === '/usr/share/ddns/default'
        ? { entries: ['duckdns.org', 'dynv6.com', 'dyn.com', 'dynu.com', 'afraid.org-basicauth', 'desec.io', 'freedns.42.pl', 'ovh.com'].map((n) => ({ name: `${n}.json`, type: 'file' })) }
        : { entries: [] };
    case 'file.stat':
      // Only a few Broadcom models have their own packet steering script.
      if (params.path === '/usr/libexec/platform/packet-steering.sh') throw Object.assign(new Error('NOT_FOUND'), { code: 4 });
      if (/^\/(mnt|media)(\/|$)/.test(String(params.path ?? ''))) return { type: 'directory', size: 4096 };
      return { type: 'file', size: 1024 };
    case 'file.read': {
      const p = String(params.path || '');
      if (p === '/proc/net/arp') {
        const rows = [
          'IP address       HW type     Flags       HW address            Mask     Device',
          '203.0.113.1      0x1         0x2         02:99:88:77:66:55     *        eth1',
          ...DEVICES.filter((d) => d.band === 'wired').map(
            (d) => `${d.ip.padEnd(16)} 0x1         0x2         ${d.mac.toLowerCase()}     *        br-lan`
          )
        ];
        return { data: rows.join('\n') + '\n' };
      }
      if (p === '/proc/stat') {
        mockCpuBusy += 18; mockCpuIdle += 82;
        return { data: `cpu  ${mockCpuBusy} 0 0 ${mockCpuIdle} 0 0 0 0 0 0\n${[0, 1, 2, 3].map((n) => `cpu${n} 0 0 0 0 0 0 0 0 0 0\n`).join('')}` };
      }
      if (p === '/proc/sys/net/netfilter/nf_conntrack_count') return { data: '184\n' };
      if (p === '/proc/sys/net/netfilter/nf_conntrack_max') return { data: '16384\n' };
      if (p === '/tmp/run/miniupnpd.leases') return { data: 'UDP:3074:192.168.1.132:3074:0:Game console\n' };
      if (p === '/usr/share/ddns/list') {
        return { data: 'duckdns.org\ncloudflare.com-v4\nno-ip.com\ndynv6.com\nfreedns.afraid.org\nhe.net\n' };
      }
      if (p === '/etc/apk/repositories.d/flux.list') {
        return { data: 'https://github.com/ipankajkumar93/flux/releases/latest/download/packages.adb\n' };
      }
      if (/^\/sys\/class\/leds\/[^/]+\/trigger$/.test(p)) {
        return { data: 'none timer heartbeat [default-on] netdev phy0tpt\n' };
      }
      if (p === '/tmp/flux-autochan.json') return { data: mockAutoChannel(11) };
      if (p === '/tmp/flux-netled.json') return { data: mockNetLed(MOCK_UCI.flux?.netled) };
      if (p in MOCK_FILES) return { data: MOCK_FILES[p] };
      return { data: '' };
    }
    case 'file.write': {
      const p = String(params.path || '');
      if (p) MOCK_FILES[p] = String(params.data ?? '');
      return {};
    }
    case 'file.exec': {
      const { command: cmd, params: execParams } = realCommand(
        String(params.command || ''),
        Array.isArray(params.params) ? params.params.map(String) : []
      );
      if (cmd.includes('apk')) {
        const other = execParams.at(-1) ?? '';
        if (execParams.includes('--upgradable')) {
          return {
            code: 0,
            stdout: (mockFluxVersion === '0.1.0-r1'
              ? 'flux-0.1.4-r1 noarch {flux} (GPL-3.0-or-later) [upgradable from: flux-0.1.0-r1]\n'
              : '') + (mockApkPkgs(mockGwPkgs, execParams)?.stdout ?? '')
          };
        }
        if (execParams.includes('--upgrade') && mockGwPkgs[other]) return mockApkPkgs(mockGwPkgs, execParams);
        if (execParams.includes('--upgrade')) {
          mockFluxVersion = '0.1.4-r1';
          return { code: 0, stdout: 'OK\n' };
        }
        if (execParams[0] === 'update') return { code: 0, stdout: 'OK\n' };
        return {
          code: 0,
          stdout: `flux-${mockFluxVersion} noarch {flux} (GPL-3.0-or-later) [installed]\nsqm-scripts-1.6.0-r1 noarch {sqm-scripts} [installed]\nwireguard-tools-1.0.20210914-r1 noarch {wireguard-tools} [installed]\n` + (mockApkPkgs(mockGwPkgs, ['list', '--installed'])?.stdout ?? '')
        };
      }
      if (cmd.includes('ping')) return { code: 0, stdout: 'PING 1.1.1.1 (1.1.1.1): 56 data bytes\n64 bytes from 1.1.1.1: seq=0 ttl=57 time=11.4 ms\n3 packets transmitted, 3 packets received, 0% packet loss' };
      if (cmd.includes('traceroute')) return { code: 0, stdout: '1  192.168.0.1  1.1 ms\n2  10.10.0.1  7.4 ms\n3  1.1.1.1  11.8 ms' };
      if (cmd.includes('nslookup')) return { code: 0, stdout: 'Server:  127.0.0.1\nAddress: 127.0.0.1:53\n\nName:    openwrt.org\nAddress: 139.59.209.225' };
      if (cmd.includes('dmesg')) return { code: 0, stdout: '[    0.000000] Booting Linux on physical CPU 0x0\n[    4.210000] mt7986-wmac 18000000.wifi: HW init complete' };
      if (cmd.includes('vnstat')) {
        const tracked = MOCK_UCI.vnstat?.['@vnstat[0]']?.interface;
        const ifaces = Array.isArray(tracked) ? tracked : (tracked ? [String(tracked)] : ['eth1']);
        return {
          code: 0,
          stdout: JSON.stringify({
            vnstatversion: '2.12',
            jsonversion: '2',
            interfaces: ifaces.map((name: string, idx: number) => ({
              name,
              traffic: {
                // 28 days (Nov 15 - Dec 12) so the demo's Weekly view has four weeks.
                day: Array.from({ length: 28 }, (_, d) => ({
                  date: { year: 2026, month: d < 16 ? 11 : 12, day: d < 16 ? 15 + d : d - 15 },
                  rx: (idx === 0 ? 4_200_000_000 : 1_800_000_000) + (d % 7) * 650_000_000,
                  tx: (idx === 0 ? 780_000_000 : 320_000_000) + (d % 7) * 120_000_000
                })),
                month: [
                  { date: { year: 2026, month: 11 }, rx: 142_000_000_000, tx: 24_000_000_000 },
                  { date: { year: 2026, month: 12 }, rx: 48_500_000_000, tx: 8_900_000_000 }
                ],
                year: [
                  { date: { year: 2025 }, rx: 1_210_000_000_000, tx: 205_000_000_000 },
                  { date: { year: 2026 }, rx: 1_640_000_000_000, tx: 281_000_000_000 }
                ]
              }
            }))
          })
        };
      }
      return { code: 0, stdout: '' };
    }
    case 'flux.history.begin':
    case 'flux.history.record':
    case 'flux.history.list':
    case 'flux.history.get':
      return mockHistory.call(method, params);
    case 'flux.monitor.thermal':
      return {
        sensors: [
          { kind: 'thermal', id: 'thermal_zone0', label: 'cpu-thermal', milliC: 44500 },
          { kind: 'hwmon', id: 'hwmon1/temp1', label: 'mt7915_phy0', milliC: 47000 }
        ]
      };
    case 'flux.monitor.capabilities': {
      const m = MOCK_UCI.flux?.monitor ?? {};
      return {
        available: true,
        tools: { netperf: true, iperf3: true, cli: false, http: true, curl: true, ping: true },
        preferredBackend: 'http',
        config: {
          persistFlash: m.persist_flash === '1',
          probeEnabled: m.probe_enabled === '1',
          probeIntervalMin: Number(m.probe_interval_min) || 5,
          probeTarget: String(m.probe_target || '1.1.1.1'),
          speedBackend: String(m.speed_backend || 'auto'),
          iperfServer: String(m.iperf_server || ''),
          speedCron: String(m.speed_cron || 'off'),
          speedCronTime: String(m.speed_cron_time || '04:15')
        },
        offload: ((d) => (d?.flow_offloading !== '1' ? 'off' : d.flow_offloading_hw === '1' ? 'hardware' : 'software'))(
          Object.values(MOCK_UCI.firewall ?? {}).find((x) => x['.type'] === 'defaults')
        ),
        apLimits: Object.fromEntries(
          Object.entries(MOCK_UCI.wireless ?? {}).flatMap(([id, s]) =>
            s['.type'] === 'wifi-device' ? [[id.replace('radio', 'phy'), 8]] : []
          )
        ),
        sqmActive: Object.values(MOCK_UCI.sqm ?? {}).some((x) => x['.type'] === 'queue' && x.enabled === '1')
      };
    }
    case 'flux.monitor.status':
      return {
        available: true,
        eventsOrdered: true,
        probeDown: false,
        probeDownSince: 0,
        events: [...mockWanEvents].reverse(),
        results: [...mockSpeedResults].reverse(),
        job: { running: false }
      };
    case 'flux.monitor.dhcp_servers':
      return { available: true, servers: [] };
    case 'flux.monitor.speed_job':
      return { running: false };
    case 'flux.monitor.downtime_log':
      return { available: true, events: [...mockWanEvents].reverse() };
    case 'flux.monitor.speed_history':
      return { available: true, results: [...mockSpeedResults].reverse() };
    case 'flux.monitor.probe_now': {
      const m = MOCK_UCI.flux?.monitor ?? {};
      const tgt = String(m.probe_target || '1.1.1.1');
      const nowSec = Math.floor(Date.now() / 1000);
      const last = mockWanEvents[mockWanEvents.length - 1];
      if (last && last.action === 'down') {
        mockWanEvents = [
          ...mockWanEvents,
          { ts: nowSec, iface: 'probe', action: 'up', ip: tgt, durationSec: Math.max(0, nowSec - last.ts), latencyMs: 11.4, anyWanUp: 1, source: 'probe' }
        ].slice(-200);
      }
      return { ok: true, reachable: true, target: tgt, latencyMs: 11.4, ts: nowSec };
    }
    case 'flux.monitor.run_speedtest': {
      const reqBk = String(params.backend || 'auto');
      const rawSrv = String(params.server || '').trim();
      const backend = reqBk === 'iperf3' ? 'iperf3' : reqBk === 'netperf' ? 'netperf' : reqBk === 'cli' ? 'cli' : 'http';
      if (backend === 'iperf3' && !rawSrv) {
        return { ok: false, error: 'Enter an iperf3 server host first (DNS IPs like 1.1.1.1 do not run iperf3).' };
      }
      const server = rawSrv || (backend === 'iperf3' ? 'iperf.he.net' : backend === 'http' ? 'speed.cloudflare.com' : backend === 'cli' ? 'ookla' : 'netperf.bufferbloat.net');
      const entry = {
        ts: Math.floor(Date.now() / 1000),
        backend,
        server,
        downMbps: Number((240 + Math.random() * 45).toFixed(1)),
        upMbps: Number((46 + Math.random() * 14).toFixed(1)),
        pingMs: Number((10.5 + Math.random() * 4).toFixed(1)),
        loadedPingMs: backend === 'netperf' ? Number((16 + Math.random() * 8).toFixed(1)) : 0,
        cpuPct: 24,
        iface: 'wan'
      };
      mockSpeedResults = [...mockSpeedResults, entry].slice(-50);
      return { ok: true, result: entry };
    }
    case 'flux.monitor.clear_history': {
      const tgt = String(params.target || 'all');
      if (!['downtime', 'speed', 'all'].includes(tgt)) return { ok: false, error: 'Unknown history' };
      if (tgt === 'downtime' || tgt === 'all') mockWanEvents = [];
      if (tgt === 'speed' || tgt === 'all') mockSpeedResults = [];
      return { ok: true };
    }
    // usteer hears every online adopted router on the LAN (as on R1/R2, 25.12.7): Roaming health reads it.
    case 'usteer.remote_hosts':
      return Object.fromEntries(
        mockMesh.role === 'controller'
          ? MOCK_BEACONS.filter((b) => !mockRemovedBeacons.has(b.ip)).map((b, i) => [b.ip, { id: 1000 + i }])
          : []
      );
    case 'flux.backhaul.status':
      if (!MOCK_UCI.wireless?.flux_bh_ap) throw Object.assign(new Error('NOT_FOUND'), { code: 4 });
      return {
        id: MOCK_GW_MAC, role: 'controller', wireless: false, cable: false, hop: 0, path: 0, link: null, parents: [], log: [], test: null,
        children: MOCK_BEACONS.filter((b) => b.uci.wireless?.flux_bh_sta).length
      };
    case 'flux.mesh.info':
      return { backhaul_links: true, usteer: true, dawn: false, usteer_active: true, dawn_active: false, engine: 'usteer', umdns: true, wpad_mesh: true, wnm: true, monitor_join: true, erase_on_leave: true, snapshot_available: mockMeshSnapshotSaved, version: '3' };
    case 'flux.mesh.status': {
      const payload = buildMockJoinPayload();
      const rev = mockMesh.role === 'controller' ? payload.profile_rev : (mockMesh.profile_rev || payload.profile_rev);
      const w = withoutRouterLinks((MOCK_UCI.wireless ?? {}) as Record<string, Record<string, unknown>>);
      let lanApTotal = 0;
      let lanApEnabled = 0;
      let roamingActive = false;
      for (const sec of Object.values(w)) {
        if (sec?.['.type'] !== 'wifi-iface') continue;
        if (sec.mode && sec.mode !== 'ap') continue;
        const net = String(sec.network || 'lan');
        if (!` ${net} `.includes(' lan ')) continue;
        lanApTotal++;
        const devSec = sec.device ? w[String(sec.device)] : null;
        const enabled = sec.disabled !== '1' && devSec?.disabled !== '1';
        if (enabled) lanApEnabled++;
        const enc = String(sec.encryption || '');
        if (enc !== 'none' && enc !== 'owe' && sec.ieee80211r === '1' && enabled) roamingActive = true;
      }
      return {
        ...mockMesh,
        roaming_active: roamingActive,
        lan_ap_total: lanApTotal,
        lan_ap_enabled: lanApEnabled,
        ...(mockMesh.role === 'agent' && mockMesh.mode === 'adopt' ? { nets: MOCK_AP_NETS ? 'guest:ok iot:checking' : '' } : {}),
        profile_rev: rev,
        ntp_server_ready: String(MOCK_UCI.system?.ntp?.enable_server || '1') === '1',
        rollback_pending: false
      };
    }
    case 'flux.mesh.new_join_code': {
      if (mockMesh.role !== 'controller') return { ok: false, message: 'Only the mesh Gateway makes join codes.' };
      const key = generateJoinKey();
      return { ok: true, code: encryptJoinCode(buildMockJoinPayload(), key), key, expires_in_sec: 600 };
    }
    case 'flux.mesh.preview_join': {
      const nowSec = Math.floor(Date.now() / 1000) + mockRouterClockOffsetSec;
      const dec = decryptJoinCode(String(params.code || ''), String(params.key || ''), nowSec);
      if (!dec.ok || !dec.payload) return { ok: false, message: dec.message || 'Invalid join code or key.' };
      const p = dec.payload;
      const curIp = String(MOCK_UCI.network?.lan?.ipaddr || '192.168.1.1').split('/')[0]!; // split always yields >=1 part
      const conflict = checkBeaconIpConflict(curIp, p.main_ip, p.mask, p.used_ips);
      const suggested = conflict === 'ok' ? curIp : pickNextFreeMeshIp(p.main_ip, p.mask, p.used_ips);
      return {
        ok: true,
        mesh_id: p.mesh_id,
        main_ip: p.main_ip,
        mask: p.mask,
        used_ips: p.used_ips,
        country: p.country || 'US',
        zonename: p.zonename || 'UTC',
        timezone: p.timezone || 'UTC',
        ntp_server_ready: Boolean(p.ntp_server_ready),
        profile_rev: p.profile_rev,
        ssid_names: p.ssids.map((s) => s.ssid),
        ssids_count: p.ssids.length,
        iat: p.iat,
        expires_in_sec: Math.max(0, 600 - (nowSec - p.iat)),
        current_ip: curIp,
        current_mask: String(MOCK_UCI.network?.lan?.netmask || '255.255.255.0'),
        current_gw: String(MOCK_UCI.network?.lan?.gateway || ''),
        already_ap_mode: String(MOCK_UCI.dhcp?.lan?.ignore || '0') === '1',
        ip_conflict: conflict,
        suggested_ip: suggested
      };
    }
    case 'flux.mesh.nodes': {
      const payload = buildMockJoinPayload();
      const ctrlRev = payload.profile_rev;
      const selfHost = String(MOCK_UCI.system?.['@system[0]']?.hostname || 'flux-demo');
      return {
        nodes: [
          { name: selfHost, ip: '192.168.1.1', mac: '02:11:22:33:44:01', port: '', role: mockMesh.role, mode: mockMesh.mode, backhaul: mockMesh.backhaul, profile_rev: ctrlRev, flux_version: mockFluxVersion, online: true, clientCount: 6, self: true },
          ...(mockMesh.role === 'controller'
            ? MOCK_BEACONS
                .filter((b) => !mockRemovedBeacons.has(b.ip))
                .map((b) => ({
                  name: b.name,
                  ip: b.ip,
                  mac: b.mac,
                  port: b.port,
                  role: 'agent',
                  mode: b.mode,
                  backhaul: b.backhaul,
                  signal: b.signal,
                  profile_rev: b.profile_rev === '__MATCH__' ? ctrlRev : b.profile_rev,
                  flux_version: b.version,
                  clientCount: b.clients.length,
                  self: false,
                  // ?apoff: the first access point has no power.
                  ...(b === MOCK_BEACONS[0] && /[?&]apoff\b/.test(globalThis.location?.search ?? '') ? { online: false } : {}),
                  paired: mockUnpaired.has(b.ip) ? 'no' : 'yes'
                }))
            : mockMesh.role === 'agent'
              ? [{ name: 'gateway-router', ip: '192.168.1.1', mac: '02:11:22:33:44:01', role: 'controller', mode: 'adopt', backhaul: 'wired', profile_rev: ctrlRev, self: false }]
              : [])
        ]
      };
    }
    case 'flux.mesh.ready_nodes':
      // Demo: two standalone Flux routers; .41 has no HTTPS, so adopting it asks before using HTTP.
      if (mockMesh.role !== 'controller') return { ok: false, error: 'not_gateway', nodes: [] };
      return { ok: true, nodes: MOCK_READY_NODES.filter((n) => !mockAdoptedReady.has(n.ip)).map(({ ip, mac, name, version }) => ({ ip, mac, name, version })) };
    case 'flux.mesh.adopt': {
      const ip = String(params.ip || '');
      const node = MOCK_READY_NODES.find((n) => n.ip === ip && !mockAdoptedReady.has(ip));
      if (mockMesh.role !== 'controller') return { ok: false, error: 'not_gateway' };
      if (!node) return { ok: false, error: 'invalid_lan_ip' };
      if (!node.https && params.allow_http !== true) return { ok: false, error: 'https_unavailable' };
      if (String(params.password ?? '') === 'wrong') return { ok: false, error: 'auth_failed' };
      const mode = params.mode === 'monitor' ? 'monitor' : 'adopt';
      if (mode === 'adopt' && !node.prepared) return { ok: false, error: 'not_prepared' };
      mockAdoptedReady.add(ip);
      return { ok: true, mode, scheme: node.https ? 'https' : 'http' };
    }
    case 'flux.snapshot.list':
      return { ok: true, snapshots: mockSnaps };
    case 'flux.snapshot.create': {
      const id = `${Math.floor(Date.now() / 1000)}-${mockSnaps.length + 1}`;
      mockSnaps = [{ id, ts: Math.floor(Date.now() / 1000), label: String(params.label ?? ''), reason: String(params.reason ?? 'manual'), hash: id, bytes: 18_500, files: Object.keys(mockSnapFiles) }, ...mockSnaps].slice(0, 5);
      return { ok: true, id, dedup: false };
    }
    case 'flux.snapshot.get': {
      const m = mockSnaps.find((x) => x.id === params.id);
      return m ? { ok: true, snapshot: { schema: 1, id: m.id, ts: m.ts, label: m.label, reason: m.reason, hash: m.hash, files: mockSnapFiles } } : { ok: false, error: 'not_found' };
    }
    case 'flux.snapshot.preview':
      return mockSnaps.some((x) => x.id === params.id)
        ? { ok: true, id: params.id, changed: [], same_device: true, from_model: 'Flux Demo Router', from_release: '25.12.6', model: 'Flux Demo Router' }
        : { ok: false, error: 'not_found' };
    // U-SNAP-MORE parity: one demo USB drive and one copy from an access point.
    case 'flux.snapshot.usb_targets':
      return { ok: true, targets: [{ mount: '/mnt/sda1', device: '/dev/sda1', fs: 'vfat', copies: mockUsbCopies }], auto: MOCK_UCI.flux?.snapshot_cfg?.usb_auto === '1', auto_mount: String(MOCK_UCI.flux?.snapshot_cfg?.usb_mount ?? '') };
    case 'flux.snapshot.copy_usb': {
      if (params.mount !== '/mnt/sda1' || !mockSnaps.some((x) => x.id === params.id)) return { ok: false, error: 'invalid_target' };
      mockUsbCopies = [...mockUsbCopies.filter((x) => x !== params.id), String(params.id)].slice(-5);
      return { ok: true, id: params.id, mount: params.mount };
    }
    case 'flux.snapshot.get_usb':
      return params.mount === '/mnt/sda1' && mockUsbCopies.includes(String(params.name))
        ? { ok: true, snapshot: { schema: 1, id: params.name, ts: Number(String(params.name).split('-')[0]), label: 'USB copy', reason: 'manual', hash: 'usb', manifest: { model: 'flux,demo', release: '25.12.6' }, files: mockSnapFiles } }
        : { ok: false, error: 'not_found' };
    case 'flux.snapshot.list_peer':
    case 'flux.snapshot.get_peer':
      return mockPeerCopies(method, params);
    case 'flux.snapshot.put_peer':
      return /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(String(params.from ?? '')) ? { ok: true, from: params.from } : { ok: false, error: 'invalid_peer' };
    case 'flux.snapshot.delete_peer':
      return { ok: true, deleted: params.from };
    case 'flux.snapshot.delete': {
      const before = mockSnaps.length;
      mockSnaps = mockSnaps.filter((x) => x.id !== params.id);
      return mockSnaps.length < before ? { ok: true } : { ok: false, error: 'not_found' };
    }
    case 'flux.alerts.get':
      return { ok: true, ntfy_configured: mockAlerts.ntfy, ntfy_url: mockAlerts.ntfy ? mockAlerts.ntfyUrl : '', ntfy_token_set: mockAlerts.ntfyToken, tg_configured: mockAlerts.tg };
    case 'flux.alerts.set_secret': {
      const tg = String(params.tg_token ?? '');
      if (tg && !/^[0-9]+:[a-zA-Z0-9_-]{20,}$/.test(tg)) return { ok: false, error: 'invalid_tg_token' };
      if (params.clear_ntfy === true) mockAlerts = { ...mockAlerts, ntfy: false, ntfyToken: false, ntfyUrl: '' };
      if (params.clear_tg === true) mockAlerts = { ...mockAlerts, tg: false };
      if (params.ntfy_url && params.ntfy_topic) mockAlerts = { ...mockAlerts, ntfy: true, ntfyUrl: String(params.ntfy_url) };
      if (params.ntfy_token) mockAlerts = { ...mockAlerts, ntfyToken: true };
      if (tg && params.tg_chat_id) mockAlerts = { ...mockAlerts, tg: true };
      return { ok: true, ntfy_configured: mockAlerts.ntfy, ntfy_token_set: mockAlerts.ntfyToken, tg_configured: mockAlerts.tg };
    }
    case 'flux.alerts.test': {
      const sw = ((MOCK_UCI.flux ?? {}) as Record<string, Record<string, unknown>>).alerts;
      const [ntfy, tg] = [mockAlerts.ntfy && sw?.ntfy_enabled !== '0', mockAlerts.tg && sw?.tg_enabled !== '0'];
      if (!ntfy && !tg) return { ok: false, error: 'not_configured' };
      return { ok: true, ntfy: ntfy ? 'ok' : 'off', telegram: tg ? 'ok' : 'off' };
    }
    case 'flux.mesh.set_roaming': {
      const on = Boolean(params.enable ?? params.roaming);
      mockMesh = { ...mockMesh, roaming: on };
      // Same as flux.mesh: 802.11r on every LAN AP network when on; removed (never '0') when off.
      for (const sec of Object.values(withoutRouterLinks((MOCK_UCI.wireless ?? {}) as Record<string, Record<string, unknown>>))) {
        if (sec?.['.type'] !== 'wifi-iface' || (sec.mode && sec.mode !== 'ap')) continue;
        if (!` ${String(sec.network || 'lan')} `.includes(' lan ')) continue;
        // As flux.mesh set_roaming (full wpad): on writes 802.11r/k/v; off removes them.
        const ft: Record<string, string> = { ieee80211r: '1', ft_over_ds: '0', ieee80211k: '1', ieee80211v: '1', bss_transition: '1' };
        delete sec.mobility_domain;
        for (const [k, v] of Object.entries(ft)) { if (on) sec[k] = v; else delete sec[k]; }
        delete sec.ft_psk_generate_local; // never written (U-FT-KEYHOLDER)
      }
      return { ok: true };
    }
    case 'flux.mesh.set_role':
      if (!['standalone', 'controller', 'agent'].includes(String(params.role)) || !['', 'wired', 'wireless'].includes(String(params.backhaul ?? '')))
        return { ok: false, error: 'Unknown role or backhaul' };
      mockMesh = {
        ...mockMesh,
        role: String(params.role || 'controller'),
        backhaul: String(params.backhaul || 'wired'),
        mode: String(params.role || 'controller') === 'standalone' ? 'standalone' : 'adopt'
      };
      return { ok: true };
    case 'flux.mesh.pair_node':
      if (mockMesh.role !== 'controller') return { ok: false, error: 'not_gateway' };
      if (!params.session) return { ok: false, error: 'sign_in' };
      mockUnpaired.delete(String(params.ip ?? ''));
      return { ok: true };
    case 'flux.mesh.check_gateway': {
      // Demo: append ?orphan to the URL to see the "removed from the mesh" banner on an AP.
      if (mockMesh.role !== 'agent' || !mockMesh.gateway_ip) return { state: 'not_agent', gateway_ip: mockMesh.gateway_ip || '' };
      const orphan = typeof location !== 'undefined' && /[?&]orphan\b/.test(location.search);
      const back = typeof location !== 'undefined' && /[?&]restorefailed\b/.test(location.search);
      const unproven = typeof location !== 'undefined' && /[?&]unproven\b/.test(location.search);
      return { state: orphan ? 'removed' : unproven ? 'unproven' : 'member', gateway_ip: mockMesh.gateway_ip, ...(back ? { restore_failed: true } : {}) };
    }
    case 'flux.mesh.identity':
      return {
        role: mockMesh.role, mode: mockMesh.mode, mesh_id: mockMesh.mesh_id || 'flux', backhaul: mockMesh.backhaul || 'wired',
        name: String(MOCK_UCI.system?.['@system[0]']?.hostname || 'flux-demo'), ver: mockFluxVersion,
        rev: mockMesh.profile_rev || '', join_id: mockMesh.join_id || '', joined: 0
      };
    case 'flux.mesh.set_mode': {
      const nextMode = String(params.mode || '');
      if (nextMode !== 'monitor' && nextMode !== 'adopt') return { ok: false, message: 'Invalid beacon mode requested.' };
      if (nextMode === 'adopt') mockSetSteering(MOCK_UCI, MOCK_STEER_DEFAULTS);
      mockMesh = {
        ...mockMesh,
        mode: nextMode,
        profile_rev: nextMode === 'monitor' ? '' : buildMockJoinPayload().profile_rev
      };
      return { ok: true, mode: nextMode, profile_rev: mockMesh.profile_rev };
    }
    case 'flux.mesh.join': {
      const nowSec = Math.floor(Date.now() / 1000) + mockRouterClockOffsetSec;
      const dec = decryptJoinCode(String(params.code || ''), String(params.key || ''), nowSec);
      if (!dec.ok || !dec.payload) return { ok: false, message: dec.message || "That join code isn't valid" };
      const monitor = Boolean(params.monitor);
      const mode = monitor ? 'monitor' : 'adopt';
      if (!monitor) {
        mockMeshSnapshotSaved = true;
        mockSetSteering(MOCK_UCI, MOCK_STEER_DEFAULTS);
      }
      mockMesh = {
        ...mockMesh,
        join_id: mockJoinId(),
        mesh_id: dec.payload.mesh_id,
        role: 'agent',
        backhaul: 'wired',
        mode,
        gateway_ip: dec.payload.main_ip,
        profile_rev: monitor ? mockMesh.profile_rev : dec.payload.profile_rev
      };
      const firstSsid = dec.payload.ssids[0]?.ssid || 'FluxDemo';
      return {
        ok: true,
        role: 'agent',
        mode,
        ssid: firstSsid,
        main_ip: dec.payload.main_ip,
        profile_rev: dec.payload.profile_rev,
        message: monitor
          ? 'Added as Monitored AP (routing & Wi-Fi SSIDs unchanged).'
          : `Adopted into mesh: Wi-Fi '${firstSsid}' and roaming synced.`
      };
    }
    case 'flux.mesh.leave':
      if (mockMesh.mode !== 'monitor') mockSetSteering(MOCK_UCI, MOCK_STEER_OFF);
      if (params.erase && mockMesh.mode !== 'monitor') mockEraseMainWifi(MOCK_UCI);
      mockMesh = { ...mockMesh, join_id: '', role: 'standalone', mode: 'standalone', gateway_ip: '', profile_rev: '', roaming: mockMesh.mode === 'monitor' ? mockMesh.roaming : false };
      return { ok: true, restored: Boolean(params.restore_snapshot) && mockMeshSnapshotSaved, ...(params.erase ? { erased: true } : {}) };
    case 'flux.mesh.save_snapshot':
      if (mockMesh.role === 'agent' && mockMesh.mode !== 'monitor') return { ok: false, message: 'This router is an Adopted AP; its pre-Adopt backup is kept as it is.' };
      mockMeshSnapshotSaved = true;
      return { ok: true };
    case 'flux.mesh.restore_snapshot':
      if (!mockMeshSnapshotSaved) return { ok: false, message: 'No pre-Adopt snapshot found.' };
      mockMeshSnapshotSaved = false;
      return { ok: true };
    case 'flux.mesh.remove_node': {
      const ipStr = String(params.ip || '').trim();
      if (!isIpv4(ipStr)) return { ok: false, error: 'Invalid IPv4 address' };
      mockRemovedBeacons.add(ipStr);
      return { ok: true };
    }
    case 'flux.mesh.sync_wifi': {
      const pl = (params.payload && typeof params.payload === 'object' ? params.payload : params) as Record<string, unknown>;
      if ((!Array.isArray(pl.ssids) || !pl.ssids.length) && !mockExplicitNoNetworks(pl)) return { ok: false, message: 'Refused: the Wi-Fi profile has no networks, so nothing was changed.' };
      return { ok: true, profile_rev: buildMockJoinPayload().profile_rev };
    }
    case 'flux.ap.probe':
    case 'flux.ap.call': {
      const targetIp = String(params.ip || '').trim();
      const ssrfErr = checkMockApSsrf(targetIp);
      if (ssrfErr) return { ok: false, error: ssrfErr };
      if (key === 'flux.ap.call' && mockUnpaired.has(targetIp) && params.allow_unproven !== true) {
        return { ok: false, unproven: true, error: 'This router did not prove that it is your access point, so nothing was sent to it.' };
      }
      const httpOnly = Boolean(MOCK_BEACONS.find((x) => x.ip === targetIp)?.httpOnly);
      if (key === 'flux.ap.probe') {
        return httpOnly
          ? { ok: true, ip: targetIp, scheme: 'http', tls: false, status: 200 }
          : { ok: true, ip: targetIp, scheme: 'https', tls: true, status: 200 };
      }
      if (httpOnly && params.allow_http !== true) {
        return {
          ok: false,
          https_required: true,
          error: 'Beacon is not reachable over HTTPS (HTTPS unreachable). Allow unencrypted HTTP for this beacon to continue.'
        };
      }
      const reqBody = params.body;
      type RpcItem = { id?: unknown; method?: unknown; params?: unknown } | null | undefined;
      const runOne = (raw: unknown) => {
        const item = raw as RpcItem;
        const id = item?.id ?? 1;
        if (item?.method === 'list') {
          return { jsonrpc: '2.0', id, result: { session: {}, uci: {}, system: {}, network: {}, iwinfo: {}, 'hostapd.phy0-ap0': {}, 'flux.clients': {}, 'flux.mesh': {}, rc: {}, luci: {}, 'luci-rpc': {}, file: {}, log: {} } };
        }
        const [, obj, meth, args] = Array.isArray(item?.params) ? item.params : [];
        // Like OpenWrt 25.12 netifd: `network.wireless status` rejects the ubus_rpc_session that every
        // /ubus call carries (UBUS_STATUS_INVALID_ARGUMENT); luci-rpc getWirelessDevices answers instead.
        if (obj === 'network.wireless' && meth === 'status') return { jsonrpc: '2.0', id, result: [2] };
        // The demo takes any password but this one, so a refused sign-in can be seen and tested.
        if (obj === 'session' && meth === 'login' && (args as { password?: unknown })?.password === 'wrong') return { jsonrpc: '2.0', id, result: [6] };
        // The backhaul service runs only while its networks are in the settings.
        if (obj === 'flux.backhaul' && !MOCK_BEACONS.find((x) => x.ip === targetIp)?.uci.wireless?.flux_bh_sta) return { jsonrpc: '2.0', id, result: [4] };
        const res = obj === 'luci-rpc' && meth === 'getWirelessDevices'
          ? mockBeaconCall(targetIp, 'network.wireless', 'status', {})
          : mockBeaconCall(targetIp, String(obj || ''), String(meth || ''), (args as Record<string, unknown>) || {});
        return { jsonrpc: '2.0', id, result: [0, res] };
      };
      const response = Array.isArray(reqBody) ? reqBody.map(runOne) : runOne(reqBody);
      return httpOnly
        ? { ok: true, scheme: 'http', tls: false, status: 200, response }
        : { ok: true, scheme: 'https', tls: true, status: 200, response };
    }
    default:
      return {};
  }
}

interface MockBeaconState {
  name: string;
  ip: string;
  mac: string;
  port: string;
  mode: 'adopt' | 'monitor';
  backhaul: 'wired' | 'wireless';
  signal?: number;
  profile_rev: string;
  /** Shared Guest/IoT Wi-Fi here, as `flux.mesh status` says it. */
  nets?: string;
  model: string;
  version: string;
  /** Non-Flux packages and their feed updates (U-PKG-UPDATES). */
  pkgs: Record<string, MockPkg>;
  clockOffsetSec: number;
  /** Simulates a beacon without flux-full/HTTPS: flux.ap needs the per-beacon allow_http opt-in. */
  httpOnly?: boolean;
  uci: Record<string, Record<string, MockSection>>;
  staged: Record<string, Record<string, MockSection>>;
  clients: { name: string; mac: string; ip: string; kind: string; band: '5' | '24' | 'wired'; port?: string; signal?: number }[];
}

/** Demo only: ?lane=blocked, mixed or filter shows why an access point keeps a shared network off. */
const mockNetsOf = (ip: string, nets: { id: string }[]) => {
  const said = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('lane') : null;
  return nets.map((n) => `${n.id}:${said && ip.endsWith('.2') ? said : 'ok'}`).join(' ');
};

const mockRemovedBeacons = new Set<string>();
// Demo only: ?unpaired=192.168.1.2 shows that access point as not paired until someone signs in to it.
const mockUnpaired = new Set<string>(
  typeof location !== 'undefined' ? new URLSearchParams(location.search).getAll('unpaired') : []
);

// Mirrors flux.mesh _apply_default_steering / _clear_mesh_roaming for the demo.
const MOCK_STEER_DEFAULTS = {
  local_mode: '0', assoc_steering: '0', load_balancing_threshold: '1', band_steering_threshold: '5',
  band_steering_min_snr: '-65', signal_diff_threshold: '8', roam_scan_snr: '-65', roam_trigger_snr: '-70',
  min_snr: '0', min_snr_kick_delay: '0'
};
const MOCK_STEER_OFF = {
  local_mode: '1', assoc_steering: '0', load_balancing_threshold: '0', band_steering_threshold: '0',
  min_snr: '0', roam_scan_snr: '0', roam_trigger_snr: '0'
};
function mockSetSteering(uciTbl: Record<string, Record<string, MockSection>> | undefined, vals: Record<string, string>): void {
  if (!uciTbl) return;
  const sec = uciTbl.usteer?.['@usteer[0]'];
  if (sec) Object.assign(sec, vals);
}
/** What `leave {erase}` deletes from the Wi-Fi settings: every access point on the LAN. */
function mockEraseMainWifi(uciTbl: Record<string, Record<string, MockSection>> | undefined): void {
  const w = uciTbl?.wireless ?? {};
  for (const [id, s] of Object.entries(w)) {
    if (s['.type'] === 'wifi-iface' && (!s.mode || s.mode === 'ap') && String(s.network || 'lan').split(' ').includes('lan')) delete w[id];
  }
}
let mockJoinSeq = 1;
const mockJoinId = () => `demo${String(Date.now() % 1e8).padStart(8, '0')}${mockJoinSeq++}`;

const MOCK_BEACONS: MockBeaconState[] = [
  {
    name: 'office-beacon',
    ip: '192.168.1.2',
    mac: '02:11:22:33:44:02',
    port: 'lan1',
    mode: 'adopt',
    backhaul: 'wired',
    profile_rev: '__MATCH__',
    model: 'JioRouter AX6000',
    version: '0.1.0-r1',
    pkgs: { usteer: { cur: '2026.05.01~1a2b3c4d-r1', next: '2026.12.16~e6549816-r1', origin: 'feeds/packages/net/usteer' }, busybox: { cur: '1.37.0-r6', next: '1.37.0-r8', origin: 'feeds/base/utils/busybox' } },
    clockOffsetSec: 0,
    uci: {
      system: { '@system[0]': { '.type': 'system', hostname: 'office-beacon', zonename: 'UTC', timezone: 'UTC' }, ntp: { '.type': 'timeserver', enabled: '1', server: ['192.168.1.1', '0.openwrt.pool.ntp.org'] } },
      network: { '@device[0]': { '.type': 'device', name: 'br-lan', type: 'bridge' }, lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.2', netmask: '255.255.255.0', gateway: '192.168.1.1', dns: ['192.168.1.1'] } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', ignore: '1', ra: 'disabled', dhcpv6: 'disabled', ndp: 'disabled' } },
      firewall: { '@defaults[0]': { '.type': 'defaults', synflood_protect: '1', flow_offloading: '0' } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '44', htmode: 'HE80', country: 'US' },
        default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home-5G', encryption: 'sae-mixed', key: 'FluxRouter1!', ieee80211r: '1' }
      },
      uhttpd: { main: { '.type': 'uhttpd', redirect_https: '1' } }
    },
    staged: {},
    clients: [
      { name: 'Studio Work Laptop', mac: 'AA:BB:CC:11:22:01', ip: '192.168.1.120', kind: 'laptop', band: '5', signal: -54 },
      { name: 'Desk Switch Dock', mac: 'AA:BB:CC:11:22:02', ip: '192.168.1.121', kind: 'desktop', band: 'wired', port: 'lan2' },
      // Associated, but the AP has no IP for it yet (DHCP and ARP live on the Gateway).
      { name: 'Visitor Phone', mac: 'AA:BB:CC:11:22:03', ip: '', kind: 'phone', band: '5', signal: -61 }
    ]
  },
  {
    name: 'upstairs-router',
    ip: '192.168.1.3',
    mac: '02:11:22:33:44:03',
    port: 'lan2',
    mode: 'monitor',
    backhaul: 'wired',
    profile_rev: 'mon001',
    model: 'OpenWrt One',
    version: '0.1.0-r1',
    pkgs: { usteer: { cur: '2026.05.01~1a2b3c4d-r1', next: '2026.12.16~e6549816-r1', origin: 'feeds/packages/net/usteer' }, busybox: { cur: '1.37.0-r6', next: '1.37.0-r8', origin: 'feeds/base/utils/busybox' } },
    clockOffsetSec: -420,
    uci: {
      system: { '@system[0]': { '.type': 'system', hostname: 'upstairs-router', zonename: 'UTC', timezone: 'UTC' }, ntp: { '.type': 'timeserver', enabled: '1', server: ['192.168.1.1'] } },
      // Router-mode Monitored AP: its own Wi-Fi clients live on `home` (10.20.30.0/24, NAT towards
      // the Gateway), so their internet limits must live on this router (lib/controlPlacement.ts).
      network: {
        lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.3', netmask: '255.255.255.0', gateway: '192.168.1.1' },
        home: { '.type': 'interface', proto: 'static', ipaddr: '10.20.30.1', netmask: '255.255.255.0' },
        wan: { '.type': 'interface', proto: 'dhcp', device: 'wan' }
      },
      // Static IP + name for its own Wi-Fi client: lives on this AP (it hands out 10.20.30.x).
      dhcp: { '@dnsmasq[0]': { '.type': 'dnsmasq', rebind_protection: '0' }, lan: { '.type': 'dhcp', interface: 'lan', ignore: '0' }, tablet_res: { '.type': 'host', mac: 'AA:BB:CC:11:33:01', ip: '10.20.30.130', name: 'Upstairs-Tablet' } },
      firewall: {
        '@defaults[0]': { '.type': 'defaults', flow_offloading: '1' },
        lan: { '.type': 'zone', name: 'lan', network: ['lan'], masq: '1' },
        home: { '.type': 'zone', name: 'home', network: ['home'] },
        home_lan: { '.type': 'forwarding', src: 'home', dest: 'lan' },
        wan: { '.type': 'zone', name: 'wan', input: 'REJECT' },
        ssh_wan: { '.type': 'rule', name: 'Allow-SSH-WAN', src: 'wan', dest_port: '22', target: 'ACCEPT', enabled: '1' }
      },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', country: 'IN' },
        radio1: { '.type': 'wifi-device', band: '2g', channel: '1', htmode: 'HE20', country: 'IN' },
        default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Upstairs-WiFi', encryption: 'psk2', key: 'short', wps_pushbutton: '1', ieee80211r: '0' },
        guest_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'guest', ssid: 'Upstairs-Guest', encryption: 'sae-mixed', key: 'GuestPass1!', isolate: '1', bridge_isolate: '1', disabled: '0' },
        iot_radio1: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'iot', ssid: 'Upstairs-IoT', encryption: 'psk2', key: 'IotPass12!', isolate: '1', bridge_isolate: '1', disabled: '0' }
      },
      sqm: { eth1: { '.type': 'queue', enabled: '1', download: '200000', upload: '50000' } },
      uhttpd: { main: { '.type': 'uhttpd', redirect_https: '0' } }
    },
    staged: {},
    clients: [
      { name: 'Upstairs Tablet', mac: 'AA:BB:CC:11:33:01', ip: '10.20.30.130', kind: 'tablet', band: '5', signal: -49 },
      { name: 'Hallway Camera', mac: 'AA:BB:CC:11:33:02', ip: '10.20.30.131', kind: 'generic', band: '24', signal: -63 }
    ]
  },
  {
    name: 'garage-ap',
    ip: '192.168.1.4',
    httpOnly: true,
    mac: '02:11:22:33:44:04',
    port: 'lan3',
    mode: 'adopt',
    backhaul: 'wired',
    profile_rev: 'stale123456',
    model: 'GL.iNet MT6000',
    version: '0.1.0-r1',
    pkgs: { usteer: { cur: '2026.05.01~1a2b3c4d-r1', next: '2026.12.16~e6549816-r1', origin: 'feeds/packages/net/usteer' }, busybox: { cur: '1.37.0-r6', next: '1.37.0-r8', origin: 'feeds/base/utils/busybox' } },
    clockOffsetSec: 0,
    uci: {
      system: { '@system[0]': { '.type': 'system', hostname: 'garage-ap', zonename: 'UTC', timezone: 'UTC' }, ntp: { '.type': 'timeserver', enabled: '1', server: ['192.168.1.1'] } },
      network: { '@device[0]': { '.type': 'device', name: 'br-lan', type: 'bridge' }, lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.4', netmask: '255.255.255.0', gateway: '192.168.1.1' } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', ignore: '1', ra: 'disabled', dhcpv6: 'disabled', ndp: 'disabled' } },
      firewall: { '@defaults[0]': { '.type': 'defaults', flow_offloading: '0' } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '149', htmode: 'HE80', country: 'US' },
        default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'OldHome-5G', encryption: 'sae-mixed', key: 'FluxRouter1!', ieee80211r: '1' }
      },
      uhttpd: { main: { '.type': 'uhttpd', redirect_https: '1' } }
    },
    staged: {},
    clients: [
      { name: 'EV Charger', mac: 'AA:BB:CC:11:44:01', ip: '192.168.1.140', kind: 'generic', band: '24', signal: -61 }
    ]
  },
  {
    name: 'loft-ap',
    ip: '192.168.1.5',
    mac: '02:11:22:33:44:05',
    port: '',
    mode: 'adopt',
    backhaul: 'wireless',
    signal: -64,
    profile_rev: '__MATCH__',
    model: 'Cudy WR3000',
    version: '0.1.4-r1',
    pkgs: { usteer: { cur: '2026.05.01~1a2b3c4d-r1', next: '2026.12.16~e6549816-r1', origin: 'feeds/packages/net/usteer' }, busybox: { cur: '1.37.0-r6', next: '1.37.0-r8', origin: 'feeds/base/utils/busybox' } },
    clockOffsetSec: 0,
    uci: {
      system: { '@system[0]': { '.type': 'system', hostname: 'loft-ap', zonename: 'UTC', timezone: 'UTC' }, ntp: { '.type': 'timeserver', enabled: '1', server: ['192.168.1.1'] } },
      network: { '@device[0]': { '.type': 'device', name: 'br-lan', type: 'bridge' }, lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.5', netmask: '255.255.255.0', gateway: '192.168.1.1' } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', ignore: '1', ra: 'disabled', dhcpv6: 'disabled', ndp: 'disabled' } },
      firewall: { '@defaults[0]': { '.type': 'defaults', flow_offloading: '0' } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '5g', channel: '100', htmode: 'HE80', country: 'US' },
        default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home-5G', encryption: 'sae-mixed', key: 'FluxRouter1!', ieee80211r: '1' },
        flux_bh_ap: { ...MOCK_LINK, device: 'radio0', mode: 'ap', hidden: '1' },
        flux_bh_sta: { ...MOCK_LINK, device: 'radio0', mode: 'sta' }
      },
      uhttpd: { main: { '.type': 'uhttpd', redirect_https: '1' } }
    },
    staged: {},
    clients: [
      { name: 'Loft Smart TV', mac: 'AA:BB:CC:11:55:01', ip: '192.168.1.150', kind: 'tv', band: '5', signal: -58 }
    ]
  }
];

/** Demo of flux/backhaul.uc on an access point: linked at once, a test takes 2 s and passes. */
const mockLinkTests = new Map<string, number>();
function mockLinkStatus(b: MockBeaconState): unknown {
  const now = Math.floor(Date.now() / 1000);
  const began = mockLinkTests.get(b.ip);
  const running = began != null && Date.now() - began < 2000;
  return {
    id: b.mac.toLowerCase(), role: 'agent', wireless: true, cable: b.backhaul === 'wired' && !running, hop: b.backhaul === 'wired' ? 0 : 1, path: 430, children: 0,
    link: { phase: 'linked', band: '5', since: 5400, connected: true, parent: MOCK_GW_MAC, signal: b.signal ?? -57, snr: 34, speed: 866, path: b.signal ? 390 : 520, hop: 1 },
    parents: [],
    log: [{ at: now - 5460, what: 'lost' }, { at: now - 5400, what: 'connected' }],
    test: began == null ? null : { running, ok: running ? null : true, why: '', took: running ? null : 2 }
  };
}

function checkMockApSsrf(ip: string): string {
  if (!/^(?:25[0-5]|2[0-4]\d|1?\d\d?)(?:\.(?:25[0-5]|2[0-4]\d|1?\d\d?)){3}$/.test(ip)) return 'Invalid IPv4 target address';
  const p = ip.split('.').map(Number);
  if (p[0]! === 0 || p[0]! === 127 || (p[0]! === 169 && p[1]! === 254) || p[0]! >= 224) return 'Blocked reserved IPv4 target'; // regex above guarantees 4 numeric parts
  const lanIp = String(MOCK_UCI.network?.lan?.ipaddr || '192.168.1.1').split('/')[0];
  if (ip === lanIp) return 'Target IP belongs to this router; use local /ubus instead';
  if (p[0] !== 192 || p[1] !== 168 || p[2] !== 1) return 'Target IP is outside local LAN subnets (blocked by SSRF guard)';
  return '';
}

/**
 * Peer snapshot copies a mock router holds (HW-52 demo): this router's own copy (br-lan MAC
 * 02:00:00:00:00:01), another router with the same default name, and a pre-HW-52 name-only copy.
 */
const MOCK_PEER_COPIES = [
  { from: 'garage-ap', id: '1797800000-0', ts: 1797800000, label: 'Manual snapshot', model: 'flux,demo-ap', release: '25.12.6', received: 1797800100, bytes: 16_200 },
  { from: 'OpenWrt-020000000001', id: '1797900000-0', ts: 1797900000, label: 'Manual snapshot', model: 'flux,demo-dsa', release: '25.12.6', received: 1797900100, bytes: 16_400 },
  { from: 'OpenWrt-488c788ae479', id: '1797950000-0', ts: 1797950000, label: 'Manual snapshot', model: 'flux,demo-dsa', release: '25.12.6', received: 1797950100, bytes: 16_300 }
];
function mockPeerCopies(method: string, params: Record<string, unknown>): unknown {
  if (method === 'list_peer') return { ok: true, peers: MOCK_PEER_COPIES };
  const c = MOCK_PEER_COPIES.find((x) => x.from === String(params.from));
  return c
    ? { ok: true, snapshot: { schema: 1, id: c.id, ts: c.ts, label: c.label, reason: 'manual', hash: 'peer', manifest: { model: c.model, release: c.release }, files: mockSnapFiles } }
    : { ok: false, error: 'not_found' };
}

function mockBeaconCall(ip: string, object: string, method: string, params: Record<string, unknown>): unknown {
  const b = MOCK_BEACONS.find((x) => x.ip === ip);
  if (!b) return { ok: false, error: `Beacon ${ip} unreachable` };
  const key = `${object}.${method}`;
  switch (key) {
    case 'session.login':
      return { ubus_rpc_session: `mockbeacon_${ip.replace(/\./g, '_')}`, timeout: 1800, expires: 1800, acls: { 'access-group': { flux: ['read', 'write'] } }, data: { username: String(params.username ?? 'root') } };
    case 'flux.snapshot.list_peer':
    case 'flux.snapshot.get_peer':
      // A Gateway or AP keeps copies of its peers (Firmware → Restore this router from).
      return mockPeerCopies(method, params);
    case 'session.access':
    case 'session.destroy':
      return {};
    case 'session.get':
      return { values: { username: 'root' } };
    case 'system.board':
      return { model: b.model, hostname: b.name, release: { distribution: 'OpenWrt', version: '25.12.6', target: 'mediatek/filogic', builddate: '1792273538' } };
    case 'system.info':
      return { localtime: Math.floor(Date.now() / 1000) + b.clockOffsetSec, uptime: 86400 * 3, load: [12000, 10000, 9000], memory: { total: 512 * 1024 * 1024, free: 280 * 1024 * 1024, available: 290 * 1024 * 1024 }, root: { total: 64 * 1024, free: 44 * 1024, used: 20 * 1024 }, tmp: { total: 245 * 1024, free: 236 * 1024, used: 9 * 1024 } };
    case 'luci.getUnixtime':
    case 'luci.getLocaltime':
      return { result: Math.floor(Date.now() / 1000) + b.clockOffsetSec };
    case 'luci.setLocaltime':
      b.clockOffsetSec = Number(params.localtime || 0) - Math.floor(Date.now() / 1000);
      return {};
    case 'luci.setPassword':
      return { result: true };
    case 'iwinfo.txpowerlist':
      return mockTxpowerList(params.device);
    case 'iwinfo.countrylist':
      return {
        results: [
          { code: 'IN', country: 'India' },
          { code: 'US', country: 'United States' },
          { code: 'GB', country: 'United Kingdom' },
          { code: 'DE', country: 'Germany' },
          { code: 'JP', country: 'Japan' }
        ]
      };
    case 'uci.get': {
      const cfg = String(params.config || '');
      const sec = params.section ? String(params.section) : '';
      const tbl = b.uci[cfg] ?? {};
      return sec ? { values: tbl[sec] ?? {} } : { values: tbl };
    }
    case 'flux.config.get': {
      const cfg = String(params.config || '');
      if (!isSecretConfig(cfg)) return { ok: false, error: 'forbidden' };
      const tbl = b.uci[cfg] ?? {};
      const strip = (s: Record<string, unknown>) => hideSecrets(cfg, s);
      const sec = params.section ? String(params.section) : '';
      if (sec) return tbl[sec] ? { values: strip(tbl[sec]) } : { ok: false, error: 'not_found' };
      return { values: Object.fromEntries(Object.entries(tbl).map(([k, s]) => [k, strip(s)])) };
    }
    case 'flux.config.changes':
      return { changes: {} };
    case 'uci.changes':
      return { changes: {} };
    case 'uci.add': {
      const cfg = String(params.config || '');
      const sec = params.name ? String(params.name) : `cfg_${mockAddSeq++}`;
      const dst = (b.staged[cfg] ??= structuredClone(b.uci[cfg] ?? {}));
      dst[sec] = { '.type': String(params.type || ''), ...((params.values ?? {}) as Record<string, unknown>) };
      return { section: sec };
    }
    case 'uci.set': {
      const cfg = String(params.config || '');
      const sec = String(params.section || '');
      const vals = (params.values ?? {}) as MockSection;
      const dst = (b.staged[cfg] ??= structuredClone(b.uci[cfg] ?? {}));
      dst[sec] = { ...(dst[sec] ?? {}), ...vals };
      return {};
    }
    case 'uci.delete': {
      const cfg = String(params.config || '');
      const sec = String(params.section || '');
      const opt = params.option ? String(params.option) : '';
      const dst = (b.staged[cfg] ??= structuredClone(b.uci[cfg] ?? {}));
      if (opt && dst[sec]) delete dst[sec][opt];
      else if (!opt) delete dst[sec];
      return {};
    }
    case 'uci.apply':
    case 'uci.commit':
      for (const [c, data] of Object.entries(b.staged)) b.uci[c] = structuredClone(data);
      if (b.uci.system?.['@system[0]']?.hostname) {
        b.name = String(b.uci.system['@system[0]'].hostname);
      }
      b.staged = {};
      return {};
    case 'uci.confirm':
    case 'uci.rollback':
    case 'uci.revert':
      b.staged = {};
      return {};
    case 'rc.list':
      return {
        firewall: { enabled: b.mode === 'monitor', running: b.mode === 'monitor' },
        odhcpd: { enabled: b.mode === 'monitor', running: b.mode === 'monitor' },
        usteer: { enabled: true, running: true },
        dawn: { enabled: false, running: false },
        umdns: { enabled: true, running: true }
      };
    case 'rc.init':
    case 'network.reload':
      return {};
    case 'network.interface.dump':
      // Like netifd: every static interface with its address; the one with `gateway` holds the default route.
      return {
        interface: Object.entries(b.uci.network ?? {})
          .filter(([, sec]) => sec?.['.type'] === 'interface' && sec.proto === 'static')
          .map(([id, sec]) => ({
            interface: id, up: true, proto: 'static', device: id === 'lan' ? 'br-lan' : `br-${id}`,
            'ipv4-address': [{ address: id === 'lan' ? b.ip : String(sec.ipaddr), mask: 24 }],
            route: sec.gateway ? [{ target: '0.0.0.0', mask: 0, nexthop: String(sec.gateway) }] : []
          }))
      };
    case 'network.device.status':
      return {
        'br-lan': { up: true, macaddr: b.mac, statistics: { rx_bytes: 120_000_000, tx_bytes: 95_000_000 } },
        lan1: { up: true, speed: '1000F', carrier: true, macaddr: b.mac, statistics: { rx_bytes: 80_000_000, tx_bytes: 60_000_000 } },
        lan2: { up: b.clients.some((c) => c.band === 'wired'), speed: '1000F', carrier: true, statistics: { rx_bytes: 40_000_000, tx_bytes: 35_000_000 } }
      };
    case 'network.wireless.status': {
      const w = b.uci.wireless ?? {};
      const out: Record<string, Record<string, unknown>> = {};
      for (const [id, sec] of Object.entries(w)) {
        if (sec?.['.type'] !== 'wifi-device') continue;
        const ifaces = Object.entries(w)
          .filter(([, iface]) => iface?.['.type'] === 'wifi-iface' && iface.device === id && iface.disabled !== '1')
          .map(([secId, iface], idx) => ({
            section: secId,
            ifname: `${id === 'radio0' ? 'phy0' : 'phy1'}-ap${idx}`,
            config: {
              mode: iface.mode || 'ap',
              network: Array.isArray(iface.network) ? iface.network : [iface.network || 'lan'],
              ssid: iface.ssid || ''
            }
          }));
        out[id] = {
          up: true,
          config: { band: sec.band || '5g', channel: sec.channel || 'auto', htmode: sec.htmode || 'HE80' },
          interfaces: ifaces
        };
      }
      return out;
    }
    case 'luci-rpc.getHostHints': {
      const hints: Record<string, { name: string; ipaddrs: string[] }> = {};
      for (const c of b.clients) hints[c.mac] = { name: c.name, ipaddrs: [c.ip] };
      return hints;
    }
    case 'luci-rpc.getDHCPLeases':
      return { dhcp_leases: b.clients.map((c) => ({ hostname: c.name, ipaddr: c.ip, macaddr: c.mac, expires: 43200 })) };
    case 'flux.mesh.info':
      return { backhaul_links: true, monitor_join: true, erase_on_leave: true, wnm: true, snapshot_available: b.mode === 'adopt', engine: 'usteer', usteer: true, dawn: false, usteer_active: true, dawn_active: false };
    case 'flux.backhaul.status':
      return mockLinkStatus(b);
    case 'flux.backhaul.test':
      mockLinkTests.set(b.ip, Date.now());
      return { ok: true };
    case 'flux.mesh.status':
      return { role: 'agent', mode: b.mode, backhaul: b.backhaul, profile_rev: b.profile_rev === '__MATCH__' ? buildMockJoinPayload().profile_rev : b.profile_rev, ...(b.mode === 'adopt' ? { nets: mockNetsOf(b.ip, (b.nets ?? '').split(' ').filter(Boolean).map((n) => ({ id: n.split(':')[0]! }))) } : {}) };
    case 'hostapd.phy0-ap0.get_clients': {
      const clients: Record<string, unknown> = {};
      for (const c of b.clients.filter((x) => x.band !== 'wired')) {
        clients[c.mac.toLowerCase()] = { assoc: true, signal: c.signal ?? -55, bytes: { rx: 45_000_000, tx: 125_000_000 }, rate: { rx: 866000, tx: 1201000 } };
      }
      return { freq: 5220, clients };
    }
    case 'iwinfo.assoclist':
      return { results: b.clients.filter((x) => x.band !== 'wired').map((c) => ({ mac: c.mac, signal: c.signal ?? -55, rx: { rate: 866000 }, tx: { rate: 1201000 } })) };
    case 'flux.clients.get':
      return {
        available: true,
        neighbors: b.clients.map((c) => ({ ip: c.ip, mac: c.mac, dev: 'br-lan', nud: 'reachable' })),
        fdb: b.clients.filter((c) => c.port).map((c) => ({ mac: c.mac, dev: c.port, master: 'br-lan', local: false })),
        ap_wifi: [],
        wifi_seen: []
      };
    case 'flux.mesh.sync_wifi': {
      const payload = (params.payload && typeof params.payload === 'object' ? params.payload : params) as Record<string, unknown>;
      const rev = typeof payload.profile_rev === 'string' && payload.profile_rev ? payload.profile_rev : buildMockJoinPayload().profile_rev;
      const incoming: JoinV3Ssid[] = Array.isArray(payload.ssids) ? payload.ssids : [];
      // As flux.mesh: an empty profile only when the Gateway says so (U-MESH-EMPTY), and a refusal changes nothing.
      if (!incoming.length && !mockExplicitNoNetworks(payload)) return { ok: false, message: 'Refused: the Wi-Fi profile has no networks, so nothing was changed.' };
      b.profile_rev = rev;
      if (Array.isArray(payload.nets)) b.nets = mockNetsOf(b.ip, payload.nets as SharedNet[]);
      if (b.uci.wireless) {
        const w = b.uci.wireless;
        if (typeof payload.country === 'string') {
          const c = payload.country.trim().toUpperCase();
          for (const sec of Object.values(w)) {
            if (sec?.['.type'] === 'wifi-device') {
              if (c) sec.country = c;
              else delete sec.country;
            }
          }
        }
        const radios = Object.entries(w)
          .filter(([, sec]) => sec?.['.type'] === 'wifi-device')
          .map(([id, sec]) => ({ id, band: inferMeshRadioBand(sec) }));
        const matched = new Set<string>();
        const lanApEntries = Object.entries(withoutRouterLinks(w)).filter(([, sec]) => {
          if (sec?.['.type'] !== 'wifi-iface') return false;
          if (sec.mode && sec.mode !== 'ap') return false;
          const net = Array.isArray(sec.network) ? sec.network.join(' ') : String(sec.network || 'lan');
          return net.split(/\s+/).includes('lan');
        });
        for (const r of radios) {
          const existing = lanApEntries.filter(([, sec]) => sec.device === r.id);
          const seenSsid = new Set<string>();
          const bandSsids = incoming.filter((spec) => {
            const sb = spec.band ? inferMeshRadioBand({ band: spec.band }) : '';
            if (sb && r.band && sb !== r.band) return false;
            const sname = String(spec.ssid || '');
            if (!sname || seenSsid.has(sname)) return false;
            seenSsid.add(sname);
            return true;
          });
          bandSsids.forEach((spec, si) => {
            let targetKey = existing.find(([id, sec]) => !matched.has(id) && sec.ssid === spec.ssid)?.[0];
            if (!targetKey && si === 0 && existing[0] && !matched.has(existing[0][0])) targetKey = existing[0][0];
            if (!targetKey) {
              let idx = 0;
              targetKey = `flux_${r.id}`;
              while (w[targetKey]) { targetKey = `flux_${r.id}_${idx++}`; }
            }
            matched.add(targetKey);
            const enc = String(spec.enc || 'psk2');
            const isOpen = enc === 'none' || enc === 'owe';
            w[targetKey] = {
              '.type': 'wifi-iface',
              device: r.id,
              mode: 'ap',
              network: 'lan',
              ssid: String(spec.ssid || ''),
              encryption: enc,
              disabled: '0',
              hidden: spec.hidden ? '1' : '0',
              isolate: spec.isolate ? '1' : '0',
              ...macFilterOf(spec),
              ...(isOpen ? { ieee80211r: '0' } : {
                key: String(spec.key || ''),
                ieee80211r: spec.roaming === false ? '0' : '1'
              })
            };
          });
          for (const [id] of existing) {
            if (!matched.has(id)) delete w[id];
          }
        }
      }
      return { ok: true, profile_rev: rev, nets: true };
    }
    case 'flux.mesh.save_snapshot':
      // Same rule as the router: refused while Adopted (the real pre-Adopt backup is kept).
      if (b.mode === 'adopt') return { ok: false, message: 'This router is an Adopted AP; its pre-Adopt backup is kept as it is.' };
      return { ok: true };
    case 'flux.mesh.set_mode': {
      const nextMode = String(params.mode || '');
      if (nextMode !== 'monitor' && nextMode !== 'adopt') return { ok: false, message: 'Invalid beacon mode requested.' };
      b.mode = nextMode;
      mockRemovedBeacons.delete(b.ip);
      if (nextMode === 'adopt') mockSetSteering(b.uci, MOCK_STEER_DEFAULTS);
      if (nextMode === 'monitor') {
        b.profile_rev = '';
        b.nets = '';
        return { ok: true, mode: 'monitor' };
      }
      const payload = (params.payload && typeof params.payload === 'object' ? params.payload : {}) as Record<string, unknown>;
      const rev = typeof payload.profile_rev === 'string' && payload.profile_rev ? payload.profile_rev : buildMockJoinPayload().profile_rev;
      b.profile_rev = rev;
      if (Array.isArray(payload.ssids) && payload.ssids.length) {
        mockBeaconCall(ip, 'flux.mesh', 'sync_wifi', { payload });
      }
      return { ok: true, mode: 'adopt', profile_rev: rev };
    }
    case 'flux.mesh.leave':
      // The real Gateway now drops a router that left on its own at the next live check.
      mockRemovedBeacons.add(b.ip);
      if (b.mode !== 'monitor') mockSetSteering(b.uci, MOCK_STEER_OFF);
      if (params.erase && b.mode !== 'monitor') mockEraseMainWifi(b.uci);
      return { ok: true, ...(params.erase ? { erased: true } : {}) };
    case 'system.reboot':
      return {};
    case 'log.read':
      return { log: [{ time: Date.now() - 10000, priority: 6, source: 1, msg: `daemon.info usteer[${b.name}]: associated peer client` }] };
    case 'file.read': {
      const p = String(params.path || '');
      if (p === '/etc/apk/repositories.d/flux.list') {
        return { data: 'https://github.com/ipankajkumar93/flux/releases/latest/download/packages.adb\n' };
      }
      if (p === '/tmp/dhcp.leases') {
        return { data: b.clients.map((c) => `${Math.floor(Date.now() / 1000) + 43200} ${c.mac} ${c.ip} ${c.name} *`).join('\n') };
      }
      if (p === '/proc/net/arp') {
        return {
          data: 'IP address       HW type     Flags       HW address            Mask     Device\n' +
            b.clients.map((c) => `${c.ip.padEnd(17)}0x1         0x2         ${c.mac}     *        br-lan`).join('\n')
        };
      }
      if (p === '/tmp/flux-autochan.json') return { data: mockAutoChannel(0, b.uci.wireless?.radio0?.channel, b.uci.wireless?.radio1?.channel) };
      if (p === '/etc/config/flux' || p === '/etc/config/wireless') return { data: '' };
      return { data: '' };
    }
    case 'file.exec': {
      const { command: cmd, params: execParams } = realCommand(
        String(params.command || ''),
        Array.isArray(params.params) ? params.params.map(String) : []
      );
      if (cmd.includes('apk')) {
        if (execParams.includes('--upgradable')) {
          return { code: 0, stdout: (b.version === '0.1.0-r1' ? 'flux-0.1.4-r1 noarch {flux} [upgradable from: flux-0.1.0-r1]\n' : '') + (mockApkPkgs(b.pkgs, execParams)?.stdout ?? '') };
        }
        if (execParams.includes('--upgrade') && b.pkgs[execParams.at(-1) ?? '']) return mockApkPkgs(b.pkgs, execParams);
        if (execParams.includes('--upgrade')) { b.version = '0.1.4-r1'; return { code: 0, stdout: 'OK\n' }; }
        if (execParams[0] === 'update') return { code: 0, stdout: 'OK\n' };
        return { code: 0, stdout: `flux-${b.version} noarch {flux} [installed]\n` + (mockApkPkgs(b.pkgs, ['list', '--installed'])?.stdout ?? '') };
      }
      return { code: 0, stdout: 'OK' };
    }
    default:
      return {};
  }
}
