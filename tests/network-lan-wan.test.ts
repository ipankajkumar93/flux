import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  getBoard, getSysInfo, getWan, getClients, getDevices, loadNetworkRangeMap, getHardwareTelemetry,
  formatPortSpeed, formatBytes, formatUptime, isPrivateIp, logTimeMs, getLog
} from '../src/lib/net';
import { loadWan, findActiveWanConflict, saveWan, reconnectWan, testWanPing, resolveWanSection } from '../src/lib/wan';
import { mockCall } from '../src/lib/mockUbus';
import {
  loadLan, saveLan, loadDnsAndRecords, saveDnsCfg, addLocalDomain, addLocalCname,
  loadActiveLeases, loadRoutesAndVlans, addStaticRoute,
  loadInterfaces, interfaceAction
} from '../src/lib/lan';
import { loadDualWan, saveDualWan } from '../src/lib/dualwan';
import { loadIpv6, saveIpv6 } from '../src/lib/ipv6';
import { loadQos, saveQos } from '../src/lib/qos';
import { loadDdns, providersFromFiles, setDdnsEnabled, addDdns, deleteDdns } from '../src/lib/ddns';
import { loadUpnp, saveUpnp } from '../src/lib/upnp';
import { ipv4Prefix3, dhcpPoolToOctets, dhcpOctetsToStartLimit, isLeaseTime } from '../src/lib/validate';

test('net.ts reads OpenWrt 25.12 board, sysinfo, WAN, clients (with iwinfo fallback), and DSA hardware telemetry', async () => {
  let statCalls = 0;
  const router = createMockRouter({
    files: {
      '/proc/net/arp': 'IP address       HW type     Flags       HW address            Mask     Device\n192.168.1.50     0x1         0x2         aa:bb:cc:dd:ee:01     *        br-lan\n192.168.1.99     0x1         0x0         00:00:00:00:00:00     *        br-lan\n',
      '/proc/sys/net/netfilter/nf_conntrack_count': '412\n',
      '/proc/sys/net/netfilter/nf_conntrack_max': '16384\n'
    },
    handlers: {
      'file.read': (p) => {
        if (p.path === '/proc/stat') {
          statCalls++;
          // First sample vs second sample -> 25% CPU busy
          return { data: statCalls === 1 ? 'cpu  100 0 0 300 0 0 0 0\n' : 'cpu  125 0 0 375 0 0 0 0\n' };
        }
        return undefined;
      },
      'flux.monitor.thermal': () => ({ sensors: [{ kind: 'thermal', id: 'thermal_zone0', label: 'cpu', milliC: 48500 }] }),
      'system.board': () => ({
        model: 'JioRouter AX6000 JIDU6101',
        board_name: 'jio,jidu6101',
        hostname: 'openwrt',
        release: { distribution: 'OpenWrt', version: '25.12.0', target: 'mediatek/filogic', description: 'OpenWrt 25.12.0' }
      }),
      'system.info': () => ({
        uptime: 90061,
        load: [32768, 16384, 8192],
        memory: { total: 1000, available: 250 },
        root: { total: 65536, avail: 49152, used: 16384 },
        tmp: { total: 1000, free: 900, used: 100 },
        localtime: Math.floor(Date.now() / 1000) + 3600
      }),
      'network.interface.dump': () => ({
        interface: [
          {
            interface: 'wan', up: true, proto: 'dhcp', l3_device: 'eth1', device: 'eth1', uptime: 3600,
            'ipv4-address': [{ address: '100.64.10.2', mask: 24 }],
            'dns-server': ['1.1.1.1'],
            route: [{ target: '0.0.0.0', nexthop: '100.64.10.1' }]
          }
        ]
      }),
      'network.wireless.status': () => ({
        radio0: { config: { band: '5g', channel: 36 }, interfaces: [{ mode: 'ap', ifname: 'phy0-ap0' }] }
      }),
      'hostapd.phy0-ap0.get_clients': () => ubusError(4), // forces iwinfo.assoclist fallback
      'iwinfo.assoclist': () => ({ results: [{ mac: 'aa:bb:cc:dd:ee:02', signal: -50 }] }),
      'luci-rpc.getHostHints': () => ({ 'AA:BB:CC:DD:EE:01': { name: 'NAS', ipv4: '192.168.1.50' } }),
      'luci-rpc.getDHCPLeases': () => ({
        dhcp_leases: [{ macaddr: 'aa:bb:cc:dd:ee:02', ipaddr: '192.168.1.120', hostname: 'Phone' }]
      }),
      'network.device.status': () => ({
        eth0: { up: true, carrier: true, speed: '10000' }, // DSA conduit -> excluded
        lan1: { devtype: 'dsa', conduit: 'eth0', up: true, carrier: true, speed: '2500F' },
        lan2: { devtype: 'dsa', conduit: 'eth0', up: false, carrier: false },
        wan: { devtype: 'dsa', conduit: 'eth0', up: true, carrier: true, speed: '1000F' }
      }),
      'log.read': () => ({
        log: [{ time: 1700000000, priority: 28, source: 1, msg: 'daemon notice' }]
      })
    }
  });
  // Restore default file.read for non-/proc/stat files
  const filesMap = router.files;
  router.handlers['file.read'] = (p) => {
    if (p.path === '/proc/stat') {
      statCalls++;
      return { data: statCalls === 1 ? 'cpu  100 0 0 300 0 0 0 0\n' : 'cpu  125 0 0 375 0 0 0 0\n' };
    }
    if (String(p.path) in filesMap) return { data: filesMap[String(p.path)] };
    return ubusError(4);
  };

  try {
    const board = await getBoard();
    assert.equal(board.model, 'JioRouter AX6000 JIDU6101');
    assert.equal(board.firmware, 'OpenWrt 25.12.0');

    const sys = await getSysInfo();
    assert.equal(sys.memUsedPct, 75);
    assert.equal(sys.storageUsedPct, 25);
    assert.equal(sys.cpuUsedPct, 25);
    assert.equal(sys.tmpTotalKb, 1000);
    assert.equal(sys.tmpUsedPct, 10);
    assert.ok(Math.abs((sys.routerClockOffsetSec ?? 0) - 3600) <= 1);

    const wan = await getWan();
    assert.equal(wan.up, true);
    assert.equal(isPrivateIp(wan.ipv4), true);

    const clients = await getClients();
    assert.equal(clients.length, 2);
    assert.equal(clients.find((c) => c.name === 'NAS')?.band, 'wired');
    assert.equal(clients.find((c) => c.name === 'Phone')?.band, '5');

    const hw = await getHardwareTelemetry();
    assert.deepEqual(hw.ports.map((p) => [p.name, p.up, formatPortSpeed(p.speedMbps)]), [
      ['lan1', true, '2.5GbE'],
      ['lan2', false, ''],
      ['wan', true, '1GbE']
    ]);
    assert.equal(hw.conntrackCount, 412);
    assert.equal(hw.conntrackMax, 16384);
    assert.equal(hw.tempC, 49);

    const logs = await getLog(10);
    assert.equal(logs[0].priority, 4); // 28 & 7
    assert.equal(logTimeMs(1700000000), 1700000000000);
    assert.equal(formatBytes(2_500_000_000), '2.50 GB');
    assert.equal(formatUptime(90061), '1d 1h 1m');
  } finally {
    router.restore();
  }
});

test('wan.ts handles PPPoE, static, VLAN device tagging, clearing optional fields, and ping validation', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1.35', peerdns: '0', dns: ['1.1.1.1', '9.9.9.9'], macaddr: 'AA:BB:CC:DD:EE:FF', mtu: '1492' }
      }
    }
  });
  try {
    const cfg = await loadWan();
    assert.equal(cfg.device, 'eth1');
    assert.equal(cfg.vlanId, '35');
    assert.equal(cfg.peerdns, false);

    await saveWan({
      proto: 'pppoe', username: 'isp@user', password: 'pw',
      ipaddr: '', netmask: '255.255.255.0', gateway: '',
      peerdns: true, dns: '', device: 'eth1', vlanId: '', macaddr: '', mtu: ''
    });
    assert.equal(router.uci.network.wan.proto, 'pppoe');
    assert.equal(router.uci.network.wan.device, 'eth1');
    assert.equal(router.uci.network.wan.dns, undefined);
    assert.equal(router.uci.network.wan.peerdns, undefined, "ISP DNS = default: option removed, not written as '1'");
    assert.equal(router.uci.network.wan.macaddr, undefined);
    assert.equal(router.uci.network.wan.mtu, undefined);
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'apply' && c.params.rollback === true));

    await reconnectWan();
    assert.ok(router.calls.some((c) => c.object === 'network.interface.wan' && c.method === 'up'));

    await assert.rejects(() => testWanPing('1.1.1.1; rm -rf /'), /Invalid host/);
    const ping = await testWanPing('1.1.1.1');
    assert.equal(ping.ok, true);
  } finally {
    router.restore();
  }
});

test('lan.ts manages LAN IP/DHCP, DNS records, leases, DSA bridge-vlans, static routes, and interfaces', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', device: 'br-lan', ipaddr: '192.168.1.1/24' },
        cfg_br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'] }
      },
      dhcp: {
        '@dnsmasq[0]': { '.type': 'dnsmasq', domain: 'lan', rebind_protection: '1', boguspriv: '1' },
        lan: { '.type': 'dhcp', interface: 'lan', start: '100', limit: '150', leasetime: '12h', dhcp_option: ['6,192.168.1.50'] }
      }
    },
    handlers: {
      'luci-rpc.getDHCPLeases': () => ({ dhcp_leases: [{ macaddr: 'aa:bb:cc:11:22:33', ipaddr: '192.168.1.111', hostname: 'nas', expires: 3600 }] }),
      'network.interface.dump': () => ({ interface: [{ interface: 'lan', proto: 'static', device: 'br-lan', up: true, 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], uptime: 500 }] })
    }
  });
  try {
    const lan = await loadLan();
    assert.equal(lan.ipaddr, '192.168.1.1');
    assert.equal(lan.netmask, '255.255.255.0');
    assert.equal(lan.dhcpDnsOption, '192.168.1.50');

    await saveLan({ ...lan, dhcpDnsOption: '' });
    assert.equal(router.uci.dhcp.lan.dhcp_option, undefined);
    // C-02: DHCP was not switched, so the IPv6 RA/DHCPv6 mode is left as it was (unset here).
    assert.equal(router.uci.dhcp.lan.ra, undefined);
    assert.equal(router.uci.dhcp.lan.dhcpv6, undefined);

    await saveLan({ ...lan, dhcp: false });
    assert.equal(router.uci.dhcp.lan.ignore, '1');
    assert.equal(router.uci.dhcp.lan.ra, 'disabled');
    assert.equal(router.uci.dhcp.lan.dhcpv6, 'disabled');

    await saveLan({ ...lan, dhcp: true });
    assert.equal(router.uci.dhcp.lan.ignore, '0');
    assert.equal(router.uci.dhcp.lan.ra, 'server');
    assert.equal(router.uci.dhcp.lan.dhcpv6, 'server');

    // Simulate network drop mid-reply when LAN IP changes (netifd moves IP before ubus HTTP reply returns)
    const callsBeforeDrop = router.calls.length;
    router.handlers['uci.apply'] = () => ubusError(-1);
    await saveLan({ ...lan, ipaddr: '192.168.1.2', dhcp: false });
    // CIDR-style config keeps its CIDR form (25.12 default) instead of being flattened.
    assert.deepEqual(router.uci.network.lan.ipaddr, ['192.168.1.2/24']);
    assert.equal(router.uci.dhcp.lan.ignore, '1');
    assert.equal(router.uci.dhcp.lan.ra, 'disabled');
    assert.equal(router.calls.slice(callsBeforeDrop).some((c) => c.object === 'uci' && c.method === 'revert'), false);
    delete router.handlers['uci.apply'];

    const dr = await loadDnsAndRecords();
    assert.equal(dr.dns.domain, 'lan');
    await saveDnsCfg({ ...dr.dns, servers: ['1.1.1.1'] });
    // C-11: the loaded noresolv is kept (it used to be forced on, dropping the ISP DNS fallback).
    assert.equal(router.uci.dhcp['@dnsmasq[0]'].noresolv, dr.dns.noresolv ? '1' : '0');

    await addLocalDomain('nas.lan', '192.168.1.50');
    await addLocalCname('plex.lan', 'nas.lan');
    // The router itself is 192.168.1.2 by now (moved above), so another device is the gateway (HW-64).
    await addStaticRoute({ iface: 'lan', target: '10.20.0.0', netmask: '255.255.255.0', gateway: '192.168.1.3' });
    // Raw bridge-vlan editing was removed from lan.ts (could cut LAN ports off); VLANs go through Segments.
    assert.equal('addBridgeVlan' in (await import('../src/lib/lan')), false);

    const rv = await loadRoutesAndVlans();
    assert.equal(rv.routes.length, 1);
    assert.equal(rv.vlans.length, 0);
    assert.equal((await loadActiveLeases())[0].hostname, 'nas');
    assert.equal((await loadInterfaces())[0].name, 'lan');

    await assert.rejects(() => interfaceAction('bad iface name!', 'up'), /Invalid interface/);
    // S-25: the session arrives through lan (192.168.1.1), so a restart is refused and a stop needs consent.
    await assert.rejects(() => interfaceAction('lan', 'restart'), /connected through/);
    await interfaceAction('lan', 'down', { confirmedLosingAccess: true });
    assert.ok(router.calls.some((c) => c.object === 'network.interface.lan' && c.method === 'down'));
  } finally {
    router.restore();
  }
});

test('dualwan.ts detects absent mwan3, configures failover/balance with route metrics, and cleans up on off', async () => {
  const rMissing = createMockRouter({ uci: { network: { wan: { '.type': 'interface', proto: 'dhcp' } } } });
  try {
    const st = await loadDualWan();
    assert.equal(st.installed, false);
  } finally {
    rMissing.restore();
  }

  const router = createMockRouter({
    stats: { '/usr/sbin/mwan3': { type: 'file' } }, // U-PKG: mwan3 installed
    uci: {
      network: {
        wan: { '.type': 'interface', proto: 'dhcp' },
        wanb: { '.type': 'interface', proto: 'dhcp' }
      },
      mwan3: {}
    }
  });
  try {
    await saveDualWan('failover', 'wan', 'wanb');
    assert.equal(router.uci.network.wan.metric, '10');
    assert.equal(router.uci.network.wanb.metric, '20');
    assert.equal((await loadDualWan()).mode, 'failover');

    await saveDualWan('balance', 'wan', 'wanb');
    assert.equal((await loadDualWan()).mode, 'balance');

    await saveDualWan('off', 'wan', 'wanb');
    assert.equal((await loadDualWan()).mode, 'off');
  } finally {
    router.restore();
  }
});

test('ipv6.ts handles server DNS announcement, relay master pairing, and cleanup on disable', async () => {
  const router = createMockRouter({
    uci: {
      network: { wan6: { '.type': 'interface', proto: 'dhcpv6' } },
      dhcp: { lan: { '.type': 'dhcp', ra: 'server', dhcpv6: 'server' } }
    }
  });
  try {
    const init = await loadIpv6();
    assert.equal(init.hasWan6, true);

    await saveIpv6({ wanEnabled: true, lanMode: 'server', hasWan6: true, dns: ['2606:4700:4700::1111'] });
    assert.deepEqual(router.uci.dhcp.lan.dns, ['2606:4700:4700::1111']);

    await saveIpv6({ wanEnabled: true, lanMode: 'relay', hasWan6: true, dns: ['2606:4700:4700::1111'] });
    assert.equal(router.uci.dhcp.lan.ndp, 'relay');
    assert.equal(router.uci.dhcp.lan.dns, undefined);
    assert.equal(router.uci.dhcp.wan6.master, '1');

    await saveIpv6({ wanEnabled: false, lanMode: 'disabled', hasWan6: true, dns: [] });
    assert.equal(router.uci.network.wan6.disabled, '1');
    assert.equal(router.uci.dhcp.wan6, undefined); // HW-26: the relay-made master section is removed whole
  } finally {
    router.restore();
  }
});

test('qos.ts, ddns.ts, and upnp.ts degrade gracefully when absent and configure UCI + init scripts when installed', async () => {
  const rEmpty = createMockRouter();
  try {
    assert.equal((await loadQos()).installed, false);
    assert.equal((await loadDdns()).installed, false);
    assert.equal((await loadUpnp()).installed, false);
  } finally {
    rEmpty.restore();
  }

  const parsedProviders = providersFromFiles(['duckdns.org.json', 'cloudflare.com-v4.json', 'duckdns.org.json']);
  assert.deepEqual(parsedProviders.map((p) => p.value), ['cloudflare.com-v4', 'duckdns.org']);

  const router = createMockRouter({
    stats: { '/usr/lib/sqm/run.sh': { type: 'file' }, '/usr/sbin/miniupnpd': { type: 'file' }, '/usr/lib/ddns/dynamic_dns_updater.sh': { type: 'file' }, '/usr/share/ddns/default/duckdns.org.json': { type: 'file' } }, // HW-36/37b/38/39: packages installed
    uci: {
      sqm: { eth1: { '.type': 'queue', interface: 'eth1', enabled: '1', download: '250000', upload: '50000', script: 'piece_of_cake.qos' } },
      ddns: {},
      upnpd: { config: { '.type': 'upnpd', enabled: '1', secure_mode: '1' } }
    },
    files: {
      '/tmp/run/miniupnpd.leases': 'TCP:25565:192.168.1.50:25565:0:Minecraft\n'
    },
    handlers: {
      'rc.list': () => ({ sqm: { enabled: true, running: true } })
    }
  });
  try {
    const qos = await loadQos();
    assert.equal(qos.installed, true);
    assert.equal(qos.running, true);
    assert.equal(qos.queue.downMbps, 250);
    await saveQos({ ...qos.queue, downMbps: 300, upMbps: 100 });
    assert.equal(router.uci.sqm.eth1.download, '300000');

    // Fractional Mbps precision + CAKE linklayer/overhead persistence & cleanup
    router.uci.sqm.eth1.download = '1500';
    router.uci.sqm.eth1.upload = '700';
    router.uci.sqm.eth1.linklayer = 'ethernet';
    router.uci.sqm.eth1.overhead = '44';
    router.handlers['rc.list'] = () => ({ sqm: { enabled: true, running: false } });
    const frac = await loadQos();
    assert.equal(frac.running, false);
    assert.equal(frac.queue.downMbps, 1.5);
    assert.equal(frac.queue.upMbps, 0.7);
    assert.equal(frac.queue.linklayer, 'ethernet');
    assert.equal(frac.queue.overhead, '44');

    await saveQos({ ...frac.queue, downMbps: 12.5, upMbps: 2.3, linklayer: 'none', overhead: '44' });
    assert.equal(router.uci.sqm.eth1.download, '12500');
    assert.equal(router.uci.sqm.eth1.upload, '2300');
    assert.equal(router.uci.sqm.eth1.linklayer, 'none');
    assert.equal(router.uci.sqm.eth1.overhead, undefined);

    await addDdns({ name: 'home', provider: 'duckdns.org', hostname: 'home.duckdns.org', username: 'nouser', password: 'tok' });
    const ddns = await loadDdns();
    assert.equal(ddns.services.length, 1);
    await setDdnsEnabled(ddns.services[0].id, false);
    assert.equal(router.uci.ddns[ddns.services[0].id].enabled, '0');
    await deleteDdns(ddns.services[0].id);
    assert.equal((await loadDdns()).services.length, 0);

    const upnp = await loadUpnp();
    assert.equal(upnp.leases.length, 1);
    assert.equal(upnp.leases[0].desc, 'Minecraft');
    await saveUpnp({ ...upnp, enabled: false });
    assert.equal(router.uci.upnpd.config.enabled, '0');
  } finally {
    router.restore();
  }
});

test('validate.ts converts DHCP pool UCI start/limit to read-only prefix + From/To octets and back', () => {
  assert.equal(ipv4Prefix3('192.168.1.1'), '192.168.1.');
  assert.equal(ipv4Prefix3('10.20.30.1'), '10.20.30.');
  assert.equal(ipv4Prefix3('192.168.1'), '');

  // Standard /24 round-trip
  const octets24 = dhcpPoolToOctets('192.168.1.1', '255.255.255.0', '100', '150');
  assert.deepEqual(octets24, {
    prefix: '192.168.1.',
    crossesBlock: false,
    fromOctet: '100',
    toOctet: '249',
    startIp: '192.168.1.100',
    endIp: '192.168.1.249'
  });
  const back24 = dhcpOctetsToStartLimit('192.168.1.1', '255.255.255.0', '50', '200');
  assert.deepEqual(back24, {
    ok: true,
    start: '50',
    limit: '151',
    fromIp: '192.168.1.50',
    toIp: '192.168.1.200'
  });

  // Upper /25 subnet round-trip (192.168.1.128/25 -> usable .129..254)
  const octets25 = dhcpPoolToOctets('192.168.1.129', '255.255.255.128', '12', '101');
  assert.deepEqual(octets25, {
    prefix: '192.168.1.',
    crossesBlock: false,
    fromOctet: '140',
    toOctet: '240',
    startIp: '192.168.1.140',
    endIp: '192.168.1.240'
  });
  assert.deepEqual(dhcpOctetsToStartLimit('192.168.1.129', '255.255.255.128', '140', '240'), {
    ok: true,
    start: '12',
    limit: '101',
    fromIp: '192.168.1.140',
    toIp: '192.168.1.240'
  });

  // Reject inverted range, network/broadcast addresses, out-of-subnet, and out-of-byte values
  assert.equal(dhcpOctetsToStartLimit('192.168.1.1', '255.255.255.0', '200', '100').ok, false);
  assert.equal(dhcpOctetsToStartLimit('192.168.1.1', '255.255.255.0', '0', '100').ok, false);
  assert.equal(dhcpOctetsToStartLimit('192.168.1.1', '255.255.255.0', '100', '255').ok, false);
  assert.equal(dhcpOctetsToStartLimit('192.168.1.129', '255.255.255.128', '100', '200').ok, false);
  assert.equal(dhcpOctetsToStartLimit('192.168.1.1', '255.255.255.0', '100', '256').ok, false);

  for (const lt of ['1h', '12h', '24h', '7d']) {
    assert.equal(isLeaseTime(lt), true);
  }
});

test('wan.ts, lan.ts, and net.ts detect WAN/LAN subnet clashes, read kernel FDB/ARP clients, and expose interface ranges', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
        guest: { '.type': 'interface', proto: 'static', device: 'br-guest', ipaddr: '192.168.3.1', netmask: '255.255.255.0' },
        wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1' }
      },
      dhcp: {
        lan: { '.type': 'dhcp', interface: 'lan', start: '100', limit: '150' },
        guest: { '.type': 'dhcp', interface: 'guest', start: '50', limit: '50' }
      }
    },
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          { interface: 'wan', up: true, proto: 'dhcp', device: 'eth1', 'ipv4-address': [{ address: '192.168.1.50', mask: 24 }] },
          { interface: 'lan', up: true, proto: 'static', device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] }
        ]
      }),
      'flux.clients.get': () => ({
        available: true,
        neighbors: [{ ip: '192.168.1.88', mac: 'aa:bb:cc:11:22:99', dev: 'br-lan', nud: 'reachable' }],
        fdb: [{ mac: 'aa:bb:cc:11:22:99', dev: 'lan2', master: 'br-lan', local: false }]
      }),
      'network.device.status': () => ({
        eth1: { up: true, statistics: { rx_bytes: 500, tx_bytes: 200 } },
        'br-lan': { up: true, type: 'bridge', 'bridge-members': ['lan1', 'lan2'], statistics: { rx_bytes: 100, tx_bytes: 50 } }
      }),
      'network.wireless.status': () => ({
        radio0: { up: true, config: { band: '2g' }, interfaces: [{ ifname: 'phy0-ap0', config: { mode: 'ap' } }] }
      }),
      'hostapd.phy0-ap0.get_clients': () => ({ clients: {} })
    }
  });

  try {
    // Active WAN overlapping LAN reports warning
    assert.match(await findActiveWanConflict(), /overlaps interface lan \(192\.168\.1\.1\)/);

    // Saving static WAN or LAN on overlapping subnet rejects before touching UCI
    await assert.rejects(() => saveWan({
      proto: 'static', username: '', password: '', ipaddr: '192.168.1.25', netmask: '255.255.255.0', gateway: '192.168.1.1',
      peerdns: true, dns: '', device: 'eth1', vlanId: '', macaddr: '', mtu: ''
    }), /overlaps/);

    await assert.rejects(() => saveLan({
      ipaddr: '192.168.3.1', netmask: '255.255.255.0', dhcp: true, start: '100', limit: '150', leasetime: '12h', dhcpDnsOption: ''
    }), /overlaps/);

    // loadNetworkRangeMap builds both UCI + DHCP pool summaries
    const ranges = await loadNetworkRangeMap();
    assert.equal(ranges.lan.dhcpRange, '192.168.1.100 – 192.168.1.249');
    assert.equal(ranges.guest.dhcpRange, '192.168.3.50 – 192.168.3.99');

    // Kernel ARP + FDB discovery via flux.clients.get
    const clients = await getClients();
    assert.equal(clients.some((c) => c.mac === 'AA:BB:CC:11:22:99' && c.band === 'wired'), true);

    const devs = await getDevices();
    assert.equal(devs[0].rxBytes, 500);
  } finally {
    router.restore();
  }

  // Dynamic non-'wan' uplink resolution + stale proto option cleanup + mockUbus interface bounce
  const ispRouter = createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
        isp: { '.type': 'interface', proto: 'pppoe', device: 'eth1', username: 'user@isp', password: 'secret' }
      }
    },
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          { interface: 'isp', up: true, proto: 'pppoe', device: 'eth1', 'ipv4-address': [{ address: '192.168.1.40', mask: 24 }], route: [{ target: '0.0.0.0', mask: 0 }] },
          { interface: 'lan', up: true, proto: 'static', device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] }
        ]
      })
    }
  });
  try {
    assert.equal(await resolveWanSection(), 'isp');
    assert.match(await findActiveWanConflict(), /Active isp \(192\.168\.1\.40\) overlaps interface lan/);
    const wCfg = await loadWan();
    assert.equal(wCfg.iface, 'isp');
    assert.equal(wCfg.proto, 'pppoe');

    // Switching pppoe -> dhcp removes stale PPPoE credentials; reconnectWan targets 'isp'
    await saveWan({ ...wCfg, proto: 'dhcp' });
    assert.equal(ispRouter.uci.network.isp.proto, 'dhcp');
    assert.equal(ispRouter.uci.network.isp.username, undefined);
    assert.equal(ispRouter.uci.network.isp.password, undefined);

    await reconnectWan(wCfg.iface);
    assert.ok(ispRouter.calls.some((c) => c.object === 'network.interface.isp' && c.method === 'up'));
    assert.deepEqual(mockCall('network.interface.wg0', 'up', {}), {});
  } finally {
    ispRouter.restore();
  }
});

test('saveLan leaves network.lan untouched when only DHCP changes, and keeps extra CIDR addresses', async () => {
  const router = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: ['192.168.1.1/24', '10.9.9.1/24'] } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', start: '100', limit: '150', leasetime: '12h' } }
    }
  });
  try {
    const lan = await loadLan();
    const before = router.calls.length;
    await saveLan({ ...lan, limit: '100' });
    assert.equal(router.uci.dhcp.lan.limit, '100');
    assert.deepEqual(router.uci.network.lan.ipaddr, ['192.168.1.1/24', '10.9.9.1/24']);
    assert.equal(router.uci.network.lan.netmask, undefined);
    assert.equal(router.calls.slice(before).some((c) => c.object === 'uci' && c.method === 'set' && c.params?.config === 'network'), false);

    router.handlers['uci.apply'] = () => ubusError(-1); // LAN IP move drops the reply
    await saveLan({ ...lan, ipaddr: '192.168.5.1', netmask: '255.255.254.0' });
    assert.deepEqual(router.uci.network.lan.ipaddr, ['192.168.5.1/23', '10.9.9.1/24']);
  } finally {
    router.restore();
  }
});

test('addStaticRoute stores the network address the kernel actually installs', async () => {
  const { routeNetwork } = await import('../src/lib/lan');
  assert.equal(routeNetwork('10.20.0.5', '255.255.255.0'), '10.20.0.0');
  assert.equal(routeNetwork('172.16.9.200', '255.255.240.0'), '172.16.0.0');
  assert.equal(routeNetwork('8.8.8.8', '255.255.255.255'), '8.8.8.8');
  const router = createMockRouter({ uci: { network: {} } });
  try {
    const stored = await addStaticRoute({ iface: 'lan', target: '10.20.0.5', netmask: '255.255.255.0', gateway: '192.168.1.2' });
    assert.equal(stored, '10.20.0.0');
    const r = Object.values(router.uci.network ?? {}).find((x) => x['.type'] === 'route');
    assert.equal(r!.target, '10.20.0.0');
  } finally {
    router.restore();
  }
});

test('WAN over a Wi-Fi uplink: detected; VLAN / MAC clone / PPPoE refused instead of silently ignored', async () => {
  const { findWifiUplink } = await import('../src/lib/wan');
  const wireless = {
    radio1: { '.type': 'wifi-device', band: '5g' },
    up: { '.type': 'wifi-iface', device: 'radio1', mode: 'sta', network: 'wwan', ssid: 'Upstream' },
    ap: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home' }
  };
  assert.equal(findWifiUplink(wireless, 'wwan'), 'Upstream');
  assert.equal(findWifiUplink(wireless, 'wan'), '');
  assert.equal(findWifiUplink({ ...wireless, up: { ...wireless.up, disabled: '1' } }, 'wwan'), '');

  // Shape recorded on 25.12.6: wwan has no device (wireless attaches to it) and carries the default route.
  const router = createMockRouter({
    uci: {
      network: { wwan: { '.type': 'interface', proto: 'dhcp' }, wan: { '.type': 'interface', proto: 'dhcp', device: 'wan' } },
      wireless
    },
    handlers: {
      'network.interface.dump': () => ({ interface: [{ interface: 'wwan', up: true, route: [{ target: '0.0.0.0', mask: 0 }] }] })
    }
  });
  try {
    const cfg = await loadWan();
    assert.equal(cfg.iface, 'wwan');
    assert.equal(cfg.wifiUplink, 'Upstream');
    await assert.rejects(() => saveWan({ ...cfg, vlanId: '10' }), /VLAN cannot be used on a Wi-Fi/);
    await assert.rejects(() => saveWan({ ...cfg, macaddr: '02:00:00:00:00:01' }), /MAC cloning/);
    await assert.rejects(() => saveWan({ ...cfg, proto: 'pppoe' }), /PPPoE is not available/);
    assert.equal(router.calls.some((c) => c.object === 'uci' && c.method === 'set' && c.params?.config === 'network'), false);
  } finally {
    router.restore();
  }
});

test('WAN on an access point (WAN disabled) is reported as such, not as a connected WAN', async () => {
  // Recorded on the Adopted AP (25.12.6): wan/wan6 disabled, default route via br-lan.
  const router = createMockRouter({
    uci: { network: { wan: { '.type': 'interface', device: 'wan', proto: 'dhcp', disabled: '1' } } },
    handlers: { 'network.interface.dump': () => ({ interface: [{ interface: 'lan', up: true, route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.1.1' }] }] }) }
  });
  try {
    const cfg = await loadWan();
    assert.equal(cfg.iface, 'wan');
    assert.equal(cfg.wanDisabled, true);
  } finally {
    router.restore();
  }
  const { readFileSync } = await import('node:fs');
  const ui = readFileSync(new URL('../src/screens/Wan.svelte', import.meta.url), 'utf8');
  assert.match(ui, /The WAN port is turned off on this router/);
  assert.match(ui, /Review internet changes/);
});
