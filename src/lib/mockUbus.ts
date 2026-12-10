// Mock ubus backend for `vite dev` and static GitHub Pages demo (`VITE_MOCK=true`).
// Tree-shaken from normal router production builds (`npm run build`).
const MOCK_WAN_IP = (typeof location !== 'undefined' && new URLSearchParams(location.search).get('wan')) || '192.168.0.210';
const MOCK_WAN_GW = MOCK_WAN_IP.startsWith('192.168.0.') ? '192.168.0.1' : '203.0.113.1';

export const MOCK_ENABLED =
  typeof import.meta !== 'undefined' && import.meta.env
    ? import.meta.env.VITE_MOCK === 'true' ||
      (import.meta.env.DEV && import.meta.env.VITE_MOCK !== 'false')
    : false;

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

function mac(i: number): string {
  const h = (n: number) => n.toString(16).padStart(2, '0');
  return `DE:AD:BE:${h((i >> 8) & 0xff)}:${h(i & 0xff)}:${h((i * 37) & 0xff)}`.toUpperCase();
}
function ip(i: number): string {
  return `192.168.1.${100 + i}`;
}

const DEVICES = SEED.map((s, i) => ({ ...s, mac: mac(i + 1), ip: ip(i + 1) }));
const now = Math.floor(Date.now() / 1000);
const UPTIME = 6 * 86400 + 4 * 3600 + 23 * 60;

const MOCK_UCI: Record<string, Record<string, any>> = {
  system: {
    '@system[0]': { '.type': 'system', hostname: 'flux-demo', timezone: 'UTC', zonename: 'UTC' },
    ntp: { '.type': 'timeserver', enabled: '1', server: ['0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org'] },
    led_status: { '.type': 'led', name: 'Status LED', sysfs: 'blue:status', trigger: 'netdev', dev: 'br-lan', interval: '50', mode: ['link', 'tx', 'rx'], default: '1' }
  },
  network: {
    cfg_br_lan: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2', 'lan3', 'lan4'] },
    lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
    wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1' },
    wan6: { '.type': 'interface', proto: 'dhcpv6', disabled: '0' }
  },
  dhcp: {
    '@dnsmasq[0]': { '.type': 'dnsmasq', domain: 'lan', rebind_protection: '1' },
    lan: { '.type': 'dhcp', interface: 'lan', start: '100', limit: '150', leasetime: '12h' }
  },
  wireless: {
    radio0: { '.type': 'wifi-device', band: '5g', channel: '36', htmode: 'HE80', country: 'US' },
    default_radio0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home-5G', encryption: 'sae-mixed', key: 'FluxRouter1!', wmm: '1' },
    radio1: { '.type': 'wifi-device', band: '2g', channel: '6', htmode: 'HE20', country: 'US' },
    default_radio1: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home-2.4G', encryption: 'sae-mixed', key: 'FluxRouter1!', wmm: '1' }
  },
  firewall: {
    '@defaults[0]': { '.type': 'defaults', synflood_protect: '1', drop_invalid: '1', flow_offloading: '0' },
    lan: { '.type': 'zone', name: 'lan', input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT', network: ['lan'] },
    wan: { '.type': 'zone', name: 'wan', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1', network: ['wan', 'wan6'] },
    '@forwarding[0]': { '.type': 'forwarding', src: 'lan', dest: 'wan' },
    parental_demo_sched_1: { '.type': 'rule', name: `Parental: ${DEVICES[1].name}`, src: 'lan', dest: 'wan', src_mac: DEVICES[1].mac, proto: 'all', target: 'REJECT', weekdays: 'Mon Tue Wed Thu Fri', start_time: '21:00', stop_time: '23:59:59', enabled: '1' },
    parental_demo_sched_2: { '.type': 'rule', name: `Parental: ${DEVICES[1].name} (part 2)`, src: 'lan', dest: 'wan', src_mac: DEVICES[1].mac, proto: 'all', target: 'REJECT', weekdays: 'Mon Tue Wed Thu Fri', start_time: '00:00:00', stop_time: '07:00', enabled: '1' },
    parental_demo_pause: { '.type': 'rule', name: `Parental Pause: ${DEVICES[4].name}`, src: 'lan', dest: 'wan', src_mac: DEVICES[4].mac, proto: 'all', target: 'REJECT', enabled: '1' },
    block_demo_ps5: { '.type': 'rule', name: `Block: ${DEVICES[5].name}`, src: 'lan', dest: 'wan', src_mac: DEVICES[5].mac, proto: 'all', target: 'REJECT', enabled: '1' }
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
  flux: {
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
    [`bw_${DEVICES[2].mac.replace(/:/g, '').toLowerCase()}`]: {
      '.type': 'bw_limit',
      mac: DEVICES[2].mac,
      ip: DEVICES[2].ip,
      name: DEVICES[2].name,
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
      assoc_steering: '1',
      load_balancing_threshold: '1',
      band_steering_threshold: '5',
      band_steering_min_snr: '-65',
      signal_diff_threshold: '8',
      roam_scan_snr: '-65',
      roam_trigger_snr: '-70',
      min_snr: '-75',
      min_snr_kick_delay: '5000'
    }
  }
};

const MOCK_STAGED_UCI: Record<string, Record<string, any>> = structuredClone(MOCK_UCI);
const MOCK_STAGED_CHANGES: Record<string, any[][]> = {};

let mockCpuBusy = 0, mockCpuIdle = 0;
let rxCounter = 42_000_000, txCounter = 18_000_000;
let mockFluxVersion = '0.1.0-r1';
let mockPendingRollback: { uci: Record<string, any>; changes: Record<string, unknown[][]> } | null = null;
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
let mockMesh = {
  role: 'controller',
  backhaul: 'wired',
  mode: 'adopt',
  roaming: true,
  join_code: 'eyAidil6IDIsICJtZXNoIjogImZsdXgtZGVtbyIsICJzZWNyZXQiOiAiZGVtby1qb2luLWNvZGUiIH0='
};
const MOCK_FILES: Record<string, string> = {
  '/etc/nftables.d/flux-bw.nft': [
    '# Managed by Flux — per-device bandwidth limits. Do not edit manually.',
    'chain flux_bw_forward {',
    '\ttype filter hook forward priority 1; policy accept;',
    `\tip daddr ${DEVICES[2].ip} limit rate over 3125 kbytes/second burst 313 kbytes drop`,
    `\tether saddr ${DEVICES[2].mac.toLowerCase()} limit rate over 1250 kbytes/second burst 125 kbytes drop`,
    '}',
    ''
  ].join('\n')
};

export function mockCall(object: string, method: string, params: Record<string, unknown>): unknown {
  if (object === '__list__') {
    return {
      session: {}, uci: {}, system: {}, file: {}, rc: {}, luci: {}, 'luci-rpc': {},
      'network.interface': {}, 'network.device': {}, 'network.wireless': {},
      iwinfo: {}, log: {}, 'rpc-sys': {}, 'hostapd.phy0-ap0': {}, 'hostapd.phy1-ap0': {},
      'flux.monitor': {}, 'flux.mesh': {}
    };
  }
  if (object.startsWith('network.interface.') && (method === 'up' || method === 'down' || method === 'status')) {
    return method === 'status' ? { up: true } : {};
  }
  const key = `${object}.${method}`;
  switch (key) {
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
        hostname: 'flux-demo',
        release: { distribution: 'OpenWRT', version: '25.12.6', target: 'mediatek/filogic', description: 'OpenWRT 25.12.6 (mock)' }
      };
    case 'system.info': {
      const total = 512 * 1024 * 1024;
      const free = Math.round(total * 0.42);
      return {
        uptime: UPTIME + (Math.floor(Date.now() / 1000) - now),
        load: [28000, 24000, 19000],
        memory: { total, free, available: free },
        root: { total: 128 * 1024, free: 96 * 1024, used: 32 * 1024, avail: 92 * 1024 }
      };
    }
    case 'uci.get': {
      const cfg = String(params.config || '');
      const sec = params.section ? String(params.section) : '';
      const tbl = MOCK_UCI[cfg] ?? {};
      if (sec) return { values: tbl[sec] ?? {} };
      return { values: tbl };
    }
    case 'uci.changes': {
      return { changes: MOCK_STAGED_CHANGES };
    }
    case 'uci.set': {
      const { config, section, values } = (params ?? {}) as any;
      const cfg = String(config || '');
      const sec = String(section || '');
      const vals = (values ?? {}) as Record<string, unknown>;
      const tgt = (MOCK_STAGED_UCI[cfg] ??= {});
      tgt[sec] = { ...(tgt[sec] ?? {}), ...vals };
      for (const [k, v] of Object.entries(vals)) {
        (MOCK_STAGED_CHANGES[cfg] ??= []).push(['set', sec, k, Array.isArray(v) ? v.join(' ') : String(v)]);
      }
      return {};
    }
    case 'uci.add': {
      const { config, type, name, values } = (params ?? {}) as any;
      const cfg = String(config || '');
      const sec = name ? String(name) : `cfg_${mockAddSeq++}`;
      const vals = (values ?? {}) as Record<string, unknown>;
      const tgt = (MOCK_STAGED_UCI[cfg] ??= {});
      tgt[sec] = { '.type': type, ...vals };
      (MOCK_STAGED_CHANGES[cfg] ??= []).push(['add', sec, type]);
      return { section: sec };
    }
    case 'uci.delete': {
      const { config, section, option } = (params ?? {}) as any;
      const cfg = String(config || '');
      const sec = String(section || '');
      const tgt = MOCK_STAGED_UCI[cfg];
      if (!tgt || !tgt[sec]) {
        throw Object.assign(new Error('NOT_FOUND'), { code: 4 });
      }
      if (option) {
        const opt = String(option);
        if (!(opt in tgt[sec])) {
          throw Object.assign(new Error('NOT_FOUND'), { code: 4 });
        }
        delete tgt[sec][opt];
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
      // Like rpcd: a rollback-protected apply keeps the old config and the applied
      // edits so `uci rollback` can restore both.
      mockPendingRollback = params?.rollback
        ? { uci: structuredClone(MOCK_UCI), changes: structuredClone(MOCK_STAGED_CHANGES) }
        : null;
      Object.assign(MOCK_UCI, structuredClone(MOCK_STAGED_UCI));
      for (const k of Object.keys(MOCK_STAGED_CHANGES)) delete MOCK_STAGED_CHANGES[k];
      return {};
    }
    case 'uci.confirm':
      if (!mockPendingRollback) throw Object.assign(new Error('NO_DATA'), { code: 5 });
      mockPendingRollback = null;
      return {};
    case 'uci.rollback': {
      if (!mockPendingRollback) throw Object.assign(new Error('NO_DATA'), { code: 5 });
      // rpcd restores the files and puts the rolled-back edits back into the session's
      // staging area (verified on OpenWrt 25.12.6).
      for (const k of Object.keys(MOCK_UCI)) delete MOCK_UCI[k];
      Object.assign(MOCK_UCI, mockPendingRollback.uci);
      Object.assign(MOCK_STAGED_CHANGES, mockPendingRollback.changes);
      mockPendingRollback = null;
      return {};
    }
    case 'uci.revert': {
      const { config } = (params ?? {}) as any;
      const cfg = String(config || '');
      if (cfg && MOCK_UCI[cfg]) {
        MOCK_STAGED_UCI[cfg] = structuredClone(MOCK_UCI[cfg]);
        delete MOCK_STAGED_CHANGES[cfg];
      }
      return {};
    }
    case 'uci.order':
    case 'uci.rename':
      return {};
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
          { interface: 'loopback', up: true, proto: 'static', l3_device: 'lo', device: 'lo', uptime: UPTIME }
        ]
      };
    case 'network.device.status':
      rxCounter += Math.round(Math.random() * 650_000);
      txCounter += Math.round(Math.random() * 220_000);
      return {
        eth0: { macaddr: '02:00:00:00:00:01', up: true, carrier: true, statistics: { rx_bytes: 0, tx_bytes: 0 } },
        eth1: { macaddr: '02:00:00:00:00:02', up: true, carrier: true, speed: '1000', statistics: { rx_bytes: rxCounter, tx_bytes: txCounter } },
        lan1: { macaddr: '02:00:00:00:00:11', devtype: 'dsa', conduit: 'eth0', up: true, carrier: true, speed: '1000', statistics: { rx_bytes: 12_000_000 + rxCounter, tx_bytes: 28_000_000 + txCounter } },
        lan2: { macaddr: '02:00:00:00:00:12', devtype: 'dsa', conduit: 'eth0', up: true, carrier: true, speed: '2500', statistics: { rx_bytes: 8_000_000 + Math.round(rxCounter * 0.4), tx_bytes: 14_000_000 + txCounter } },
        lan3: { macaddr: '02:00:00:00:00:13', devtype: 'dsa', conduit: 'eth0', up: false, carrier: false, statistics: { rx_bytes: 0, tx_bytes: 0 } },
        lan4: { macaddr: '02:00:00:00:00:14', devtype: 'dsa', conduit: 'eth0', up: true, carrier: true, speed: '100', statistics: { rx_bytes: 4_000_000 + Math.round(rxCounter * 0.1), tx_bytes: 9_000_000 } },
        'br-lan': { macaddr: '02:00:00:00:00:01', type: 'bridge', 'bridge-members': ['lan1', 'lan2', 'lan3', 'lan4'], up: true, carrier: true, statistics: { rx_bytes: txCounter, tx_bytes: rxCounter } },
        'phy0-ap0': { macaddr: '02:00:00:00:00:03', up: true, carrier: true, statistics: { rx_bytes: 1_200_000, tx_bytes: 3_400_000 } },
        'phy1-ap0': { macaddr: '02:00:00:00:00:04', up: true, carrier: true, statistics: { rx_bytes: 900_000, tx_bytes: 2_100_000 } }
      };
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
      const out: Record<string, { name: string; ipv4: string }> = {
        '02:00:00:00:00:01': { name: 'flux-demo.lan', ipv4: '192.168.1.1' },
        '02:99:88:77:66:55': { name: 'upstream-gw', ipv4: MOCK_WAN_GW }
      };
      for (const d of DEVICES) out[d.mac] = { name: d.name, ipv4: d.ip };
      return out;
    }
    case 'luci-rpc.getDHCPLeases':
      return { dhcp_leases: DEVICES.map((d) => ({ macaddr: d.mac, ipaddr: d.ip, hostname: d.name, expires: 43200 })) };
    case 'luci-rpc.getWirelessDevices':
    case 'network.wireless.status':
      return {
        radio0: { config: { band: '5g', channel: 36 }, interfaces: [{ section: 'default_radio0', ifname: 'phy0-ap0', config: { mode: 'ap', ssid: 'Home-5G', network: ['lan'] } }] },
        radio1: { config: { band: '2g', channel: 6 }, interfaces: [{ section: 'default_radio1', ifname: 'phy1-ap0', config: { mode: 'ap', ssid: 'Home-2.4G', network: ['lan'] } }] }
      };
    case 'iwinfo.devices':
      return { devices: ['phy0-ap0', 'phy1-ap0'] };
    case 'iwinfo.info': {
      const is5 = String(params.device || '').startsWith('phy0');
      return {
        max_ap: 4,
        mbssid_support: 1,
        country: 'US',
        txpower: 20,
        channel: is5 ? 36 : 6,
        hwmodes: is5 ? ['a', 'n', 'ac', 'ax'] : ['b', 'g', 'n', 'ax'],
        htmodes: is5 ? ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'HE20', 'HE40', 'HE80'] : ['HT20', 'HT40', 'HE20', 'HE40']
      };
    }
    case 'iwinfo.htmodes':
      return {
        htmodes: String(params.device || '').startsWith('phy0')
          ? ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'HE20', 'HE40', 'HE80']
          : ['HT20', 'HT40', 'HE20', 'HE40']
      };
    case 'iwinfo.hwmodes':
      return {
        hwmodes: String(params.device || '').startsWith('phy0') ? ['a', 'n', 'ac', 'ax'] : ['b', 'g', 'n', 'ax']
      };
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
      return {
        results: [
          { dbm: 0, mw: 1, active: false },
          { dbm: 5, mw: 3, active: false },
          { dbm: 10, mw: 10, active: false },
          { dbm: 14, mw: 25, active: false },
          { dbm: 17, mw: 50, active: false },
          { dbm: 20, mw: 100, active: true },
          ...(String(params.device || '').startsWith('phy0') ? [{ dbm: 23, mw: 199, active: false }] : [])
        ]
      };
    case 'iwinfo.assoclist': {
      const band = String(params.device || '').startsWith('phy0') ? '5' : '24';
      return { results: DEVICES.filter((d) => d.band === band).map((d) => ({ mac: d.mac, signal: d.dbm ?? -60 })) };
    }
    case 'iwinfo.scan':
      return {
        results: [
          { ssid: 'Neighbor-5G', bssid: '11:22:33:44:55:66', channel: 36, signal: -64, encryption: { enabled: true, authentication: ['psk'] } },
          { ssid: 'CafeWiFi', bssid: '11:22:33:44:55:77', channel: 6, signal: -72, encryption: { enabled: true, authentication: ['sae', 'psk'] } },
          { ssid: 'MeshNextDoor', bssid: '11:22:33:44:55:88', channel: 1, signal: -78, encryption: { enabled: true, authentication: ['psk'] } }
        ]
      };
    case 'iwinfo.freqlist':
      return {
        results: String(params.device || '').startsWith('phy0')
          ? [
              { channel: 36, mhz: 5180, restricted: false },
              { channel: 40, mhz: 5200, restricted: false },
              { channel: 44, mhz: 5220, restricted: false },
              { channel: 48, mhz: 5240, restricted: false },
              { channel: 149, mhz: 5745, restricted: false }
            ]
          : [
              { channel: 1, mhz: 2412, restricted: false },
              { channel: 6, mhz: 2437, restricted: false },
              { channel: 11, mhz: 2462, restricted: false }
            ]
      };
    case 'rc.list':
      return {
        dnsmasq: { enabled: true, running: true },
        odhcpd: { enabled: true, running: true },
        // Real 25.12.6: fw4 loads nftables rules and exits, so rc reports running:false
        // and service.list has no instances for it; plain scripts carry no `running`.
        firewall: { enabled: true, running: false, start: 19 },
        boot: { enabled: true, start: 10, stop: 90 },
        dropbear: { enabled: true, running: true },
        uhttpd: { enabled: true, running: true },
        sqm: { enabled: true, running: true },
        vnstat: { enabled: true, running: true },
        usteer: { enabled: true, running: true },
        umdns: { enabled: true, running: true }
      };
    case 'service.list': {
      const daemons = ['dnsmasq', 'odhcpd', 'dropbear', 'uhttpd', 'sqm', 'vnstat', 'usteer', 'umdns'];
      const out: Record<string, unknown> = { firewall: {} };
      for (const d of daemons) out[d] = { instances: { instance1: { running: true, pid: 1000 + d.length } } };
      return out;
    }
    case 'rc.init':
      return {};
    case 'luci.getUnixtime':
    case 'luci.getLocaltime':
      return { result: Math.floor(Date.now() / 1000) };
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
          { time: Date.now() - 8000, priority: 4, source: 1, msg: 'kern.warn kernel: sample warning event' }
        ]
      };
    case 'file.stat':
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
        return { data: `cpu  ${mockCpuBusy} 0 0 ${mockCpuIdle} 0 0 0 0 0 0\n` };
      }
      if (p === '/proc/sys/net/netfilter/nf_conntrack_count') return { data: '184\n' };
      if (p === '/proc/sys/net/netfilter/nf_conntrack_max') return { data: '16384\n' };
      if (p === '/sys/class/thermal/thermal_zone0/temp') return { data: '47000\n' };
      if (p === '/usr/share/ddns/list') {
        return { data: 'duckdns.org\ncloudflare.com-v4\nno-ip.com\ndynv6.com\nfreedns.afraid.org\nhe.net\n' };
      }
      if (p === '/etc/apk/repositories.d/flux.list') {
        return { data: 'https://github.com/ipankajkumar93/flux/releases/latest/download/packages.adb\n' };
      }
      if (/^\/sys\/class\/leds\/[^/]+\/trigger$/.test(p)) {
        return { data: 'none timer heartbeat [default-on] netdev phy0tpt\n' };
      }
      if (p in MOCK_FILES) return { data: MOCK_FILES[p] };
      return { data: '' };
    }
    case 'file.write': {
      const p = String(params.path || '');
      if (p) MOCK_FILES[p] = String(params.data ?? '');
      return {};
    }
    case 'file.exec': {
      const cmd = String(params.command || '');
      const execParams = Array.isArray(params.params) ? params.params.map(String) : [];
      if (cmd.includes('apk')) {
        if (execParams.includes('--upgradable')) {
          return {
            code: 0,
            stdout: mockFluxVersion === '0.1.0-r1'
              ? 'flux-0.1.4-r1 noarch {flux} (GPL-3.0-or-later) [upgradable from: flux-0.1.0-r1]\n'
              : ''
          };
        }
        if (execParams.includes('--upgrade')) {
          mockFluxVersion = '0.1.4-r1';
          return { code: 0, stdout: 'OK\n' };
        }
        if (execParams[0] === 'update') return { code: 0, stdout: 'OK\n' };
        return {
          code: 0,
          stdout: `flux-${mockFluxVersion} noarch {flux} (GPL-3.0-or-later) [installed]\nsqm-scripts-1.6.0-r1 noarch {sqm-scripts} [installed]\nwireguard-tools-1.0.20210914-r1 noarch {wireguard-tools} [installed]\nddns-scripts-2.8.2-r40 noarch {ddns-scripts} [installed]\n`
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
                // Demo-only 5-minute (24 h) and hourly (7 d) buckets with an evening peak.
                fiveminute: Array.from({ length: 288 }, (_, i) => {
                  const ts = Math.floor(Date.now() / 300000) * 300 - (287 - i) * 300;
                  const h = new Date(ts * 1000).getHours() + new Date(ts * 1000).getMinutes() / 60;
                  const base = 1.5 + 6 * Math.max(0, Math.sin(((h - 7) / 16) * Math.PI)) + (h >= 19 && h <= 23 ? 9 : 0);
                  const wob = 0.6 + 0.4 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.37));
                  const spike = i % 97 === 40 ? 4 : 1;
                  const rxMbps = base * wob * spike * (idx === 0 ? 1 : 0.4);
                  return { timestamp: ts, rx: Math.round((rxMbps * 1e6 * 300) / 8), tx: Math.round((rxMbps * 0.22 * 1e6 * 300) / 8) };
                }),
                hour: Array.from({ length: 168 }, (_, i) => {
                  const ts = Math.floor(Date.now() / 3600000) * 3600 - (167 - i) * 3600;
                  const h = new Date(ts * 1000).getHours();
                  const base = 1.2 + 5 * Math.max(0, Math.sin(((h - 7) / 16) * Math.PI)) + (h >= 19 && h <= 23 ? 7 : 0);
                  const rxMbps = base * (0.7 + 0.3 * Math.abs(Math.sin(i * 0.9))) * (idx === 0 ? 1 : 0.4);
                  return { timestamp: ts, rx: Math.round((rxMbps * 1e6 * 3600) / 8), tx: Math.round((rxMbps * 0.22 * 1e6 * 3600) / 8) };
                }),
                day: Array.from({ length: 7 }, (_, d) => ({
                  date: { year: 2026, month: 12, day: 3 + d },
                  rx: (idx === 0 ? 4_200_000_000 : 1_800_000_000) + d * 650_000_000,
                  tx: (idx === 0 ? 780_000_000 : 320_000_000) + d * 120_000_000
                })),
                month: [
                  { date: { year: 2026, month: 11 }, rx: 142_000_000_000, tx: 24_000_000_000 },
                  { date: { year: 2026, month: 12 }, rx: 48_500_000_000, tx: 8_900_000_000 }
                ]
              }
            }))
          })
        };
      }
      return { code: 0, stdout: '' };
    }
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
        }
      };
    }
    case 'flux.monitor.status':
      return {
        available: true,
        probeDown: false,
        probeDownSince: 0,
        events: [...mockWanEvents].reverse(),
        results: [...mockSpeedResults].reverse(),
        job: { running: false }
      };
    case 'flux.monitor.speed_job':
      return { running: false };
    case 'flux.monitor.downtime_log':
      return { available: true, events: [...mockWanEvents].reverse() };
    case 'flux.monitor.speed_history':
      return { available: true, results: [...mockSpeedResults].reverse() };
    case 'flux.monitor.probe_now': {
      const m = MOCK_UCI.flux?.monitor ?? {};
      const tgt = String(m.probe_target || '1.1.1.1');
      return { ok: true, reachable: true, target: tgt, latencyMs: 11.4, ts: Math.floor(Date.now() / 1000) };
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
        loadedPingMs: backend === 'netperf' ? Number((16 + Math.random() * 8).toFixed(1)) : 0
      };
      mockSpeedResults = [...mockSpeedResults, entry].slice(-50);
      return { ok: true, result: entry };
    }
    case 'flux.monitor.clear_history': {
      const tgt = String(params.target || 'all');
      if (tgt === 'downtime' || tgt === 'all') mockWanEvents = [];
      if (tgt === 'speed' || tgt === 'all') mockSpeedResults = [];
      return { ok: true };
    }
    case 'flux.mesh.info':
      return { usteer: true, dawn: false, engine: 'usteer', umdns: true, wpad_mesh: true, monitor_join: true, version: '3' };
    case 'flux.mesh.status':
      return { ...mockMesh };
    case 'flux.mesh.nodes':
      return {
        nodes: [
          { name: 'flux-demo', ip: '192.168.1.1', role: mockMesh.role, mode: mockMesh.mode, backhaul: mockMesh.backhaul, self: true },
          ...(mockMesh.role === 'controller'
            ? [
                { name: 'office-beacon', ip: '192.168.1.2', role: 'agent', mode: 'adopt', backhaul: 'wired', self: false },
                { name: 'upstairs-router', ip: '192.168.1.3', role: 'agent', mode: 'monitor', backhaul: 'wired', self: false }
              ]
            : mockMesh.role === 'agent'
              ? [{ name: 'main-router', ip: '192.168.1.1', role: 'controller', mode: 'adopt', backhaul: 'wired', self: false }]
              : [])
        ]
      };
    case 'flux.mesh.set_roaming':
      mockMesh = { ...mockMesh, roaming: Boolean(params.enable ?? params.roaming) };
      return { ok: true };
    case 'flux.mesh.set_role':
      mockMesh = {
        ...mockMesh,
        role: String(params.role || 'controller'),
        backhaul: String(params.backhaul || 'wired'),
        mode: String(params.role || 'controller') === 'standalone' ? 'standalone' : 'adopt'
      };
      return { ok: true };
    case 'flux.mesh.join': {
      const code = String(params.code || '').trim();
      if (!code) return { ok: false, message: "That join code isn't valid" };
      const monitor = Boolean(params.monitor);
      const mode = monitor ? 'monitor' : 'adopt';
      mockMesh = { ...mockMesh, role: 'agent', backhaul: 'wired', mode };
      return {
        ok: true,
        role: 'agent',
        mode,
        ssid: 'FluxDemo',
        message: monitor
          ? 'Added to mesh in Monitor mode (router settings unchanged).'
          : "Wi-Fi synced to 'FluxDemo' and roaming enabled."
      };
    }
    case 'flux.mesh.leave':
      mockMesh = { ...mockMesh, role: 'standalone', mode: 'standalone' };
      return { ok: true };
    default:
      return {};
  }
}
