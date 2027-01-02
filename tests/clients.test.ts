import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArpTable, buildTopologyScope, resolveClients, stripLocalDomain } from '../src/lib/clients';
import { getNeighbors, savedDeviceNames } from '../src/lib/net';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { fixture } from './helpers/fixture';

// Regression (user report 2026-12-14): Wi-Fi stations with only an IPv6 address were dropped while
// LuCI listed them. luci-rpc field names verified in openwrt-25.12 libs/rpcd-mod-luci/src/luci.c:
// getHostHints → { ipaddrs[], ip6addrs[], name }; getDHCPLeases → dhcp6_leases[{ ip6addr, ip6addrs[] (with /prefix), macaddr?, hostname }].
test('IPv6-only Wi-Fi clients are listed alongside IPv4 ones (hints, DHCPv6 leases, dual-stack preference)', () => {
  const scope = buildTopologyScope(fixture({
    devStatus: { 'br-lan': { macaddr: '02:00:00:00:00:01' } },
    ifaceDump: {
      interface: [{
        interface: 'lan', l3_device: 'br-lan', device: 'br-lan',
        'ipv4-address': [{ address: '192.168.1.1', mask: 24 }],
        'ipv6-address': [{ address: 'fd00:1::1', mask: 64 }]
      }]
    },
    wifiIfaces: ['phy1-ap0']
  }));
  const assoc = Object.fromEntries(
    ['AA:00:00:00:00:01', 'AA:00:00:00:00:02', 'AA:00:00:00:00:03', 'AA:00:00:00:00:04', 'AA:00:00:00:00:05']
      .map((m) => [m, { band: '5' as const, signal: 3, signalDbm: -55, ifname: 'phy1-ap0' }])
  );

  const clients = resolveClients({
    hints: {
      'AA:00:00:00:00:01': { name: 'v4-phone', ipaddrs: ['192.168.1.101'] },
      'AA:00:00:00:00:02': { name: 'v4-laptop', ipaddrs: ['192.168.1.102'] },
      // dual-stack: IPv4 must stay the displayed address
      'AA:00:00:00:00:03': { name: 'dual-tablet', ipaddrs: ['192.168.1.103'], ip6addrs: ['fe80::3', 'fd00:1::103'] },
      // IPv6-only, known from host hints; global address preferred over link-local
      'aa:00:00:00:00:04': { name: 'v6-watch', ip6addrs: ['fe80::4', 'fd00:1::104'] },
      // the router itself must still be excluded via its IPv6 address
      '02:00:00:00:00:99': { name: 'OpenWrt', ip6addrs: ['fd00:1::1'] }
    },
    leases: {
      dhcp_leases: [],
      // IPv6-only, known only from a DHCPv6 lease (macaddr derived from DUID-LL)
      dhcp6_leases: [{ macaddr: 'aa:00:00:00:00:05', hostname: 'v6-sensor', ip6addr: 'fd00:1::105/128', ip6addrs: ['fd00:1::105/128'] },
        { duid: '0004abcdef', hostname: 'no-mac', ip6addr: 'fd00:1::200' }]
    },
    assoc,
    wifiOk: true,
    arp: [],
    arpOk: false,
    scope
  });

  const byName = Object.fromEntries(clients.map((c) => [c.name, c]));
  assert.equal(clients.length, 5, `expected 5 Wi-Fi clients, got ${clients.map((c) => c.name).join(', ')}`);
  assert.equal(byName['dual-tablet']?.ip, '192.168.1.103');
  assert.equal(byName['v6-watch']?.ip, 'fd00:1::104');
  assert.equal(byName['v6-watch']?.band, '5');
  assert.equal(byName['v6-sensor']?.ip, 'fd00:1::105');
  assert.equal(byName['no-mac'], undefined);
  assert.equal(byName['OpenWrt'], undefined);
});

test('parseArpTable preserves interface column and filters incomplete/loopback entries', () => {
  const arp = parseArpTable([
    'IP address       HW type     Flags       HW address            Mask     Device',
    '192.168.0.1      0x1         0x2         74:fe:ce:65:44:0d     *        phy0-sta0',
    '192.168.1.222    0x1         0x2         80:ca:52:fd:54:6b     *        br-lan',
    '192.168.1.99     0x1         0x0         aa:bb:cc:dd:ee:ff     *        br-lan',
    '127.0.0.1        0x1         0x2         00:00:00:00:00:00     *        lo'
  ].join('\n'));

  assert.deepEqual(arp, [
    { ip: '192.168.0.1', mac: '74:FE:CE:65:44:0D', dev: 'phy0-sta0' },
    { ip: '192.168.1.222', mac: '80:CA:52:FD:54:6B', dev: 'br-lan' }
  ]);
});

test('WWAN client mode excludes upstream Wi-Fi network neighbors and router self entries', () => {
  const scope = buildTopologyScope(fixture({
    devStatus: {
      'br-lan': { macaddr: '48:8c:78:8a:e4:79' },
      'phy0-sta0': { macaddr: '4a:8c:78:8a:e4:7a' }
    },
    ifaceDump: {
      interface: [
        {
          interface: 'wwan',
          l3_device: 'phy0-sta0',
          device: 'phy0-sta0',
          'ipv4-address': [{ address: '192.168.0.123', mask: 24 }],
          route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.0.1' }]
        },
        {
          interface: 'lan',
          l3_device: 'br-lan',
          device: 'br-lan',
          'ipv4-address': [{ address: '192.168.1.1', mask: 24 }]
        }
      ]
    },
    firewallValues: {
      lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
      wan: { '.type': 'zone', name: 'wan', masq: '1', network: ['wwan'] }
    },
    staIfaces: ['phy0-sta0']
  }));

  const arp = parseArpTable([
    'IP address       HW type     Flags       HW address            Mask     Device',
    '192.168.0.1      0x1         0x2         74:fe:ce:65:44:0d     *        phy0-sta0',
    '192.168.0.10     0x1         0x2         88:a2:9e:b6:d4:ac     *        phy0-sta0',
    '192.168.0.11     0x1         0x2         88:a2:9e:b6:d4:ce     *        phy0-sta0',
    '192.168.0.125    0x1         0x2         1a:ef:53:6d:fd:95     *        phy0-sta0',
    '192.168.1.222    0x1         0x2         80:ca:52:fd:54:6b     *        br-lan'
  ].join('\n'));

  const hints = {
    '74:FE:CE:65:44:0D': { ipv4: '192.168.0.1' },
    '88:A2:9E:B6:D4:AC': { ipv4: '192.168.0.10' },
    '88:A2:9E:B6:D4:CE': { ipv4: '192.168.0.11' },
    '4A:8C:78:8A:E4:7A': { ipv4: '192.168.0.123' },
    '1A:EF:53:6D:FD:95': { ipv4: '192.168.0.125' },
    '80:CA:52:FD:54:6B': { ipv4: '192.168.1.222' },
    '48:8C:78:8A:E4:79': { name: 'OpenWrt.lan', ipv4: '192.168.1.1' }
  };

  const clients = resolveClients({
    hints,
    leases: { dhcp_leases: [{ macaddr: '80:ca:52:fd:54:6b', ipaddr: '192.168.1.222', hostname: 'laptop' }] },
    assoc: {},
    wifiOk: true,
    arp,
    arpOk: true,
    scope
  });

  assert.equal(clients.length, 1);
  assert.equal(clients[0].mac, '80:CA:52:FD:54:6B');
  assert.equal(clients[0].ip, '192.168.1.222');
  assert.equal(clients[0].band, 'wired');
});

test('Read-only ACL fallback (no firewall UCI) still filters WWAN sta & upstream hints', () => {
  const scope = buildTopologyScope(fixture({
    devStatus: { 'br-lan': { macaddr: '48:8c:78:8a:e4:79' } },
    ifaceDump: {
      interface: [
        {
          interface: 'wwan',
          l3_device: 'phy0-sta0',
          device: 'phy0-sta0',
          'ipv4-address': [{ address: '192.168.0.123', mask: 24 }],
          route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.0.1' }]
        },
        {
          interface: 'lan',
          l3_device: 'br-lan',
          device: 'br-lan',
          'ipv4-address': [{ address: '192.168.1.1', mask: 24 }]
        }
      ]
    },
    firewallValues: null,
    staIfaces: ['phy0-sta0']
  }));

  const clients = resolveClients({
    hints: {
      '74:FE:CE:65:44:0D': { ipv4: '192.168.0.1' },
      '88:A2:9E:B6:D4:AC': { ipaddrs: ['192.168.0.10'] },
      '48:8C:78:8A:E4:79': { name: 'OpenWrt.lan', ipv4: '192.168.1.1' },
      '80:CA:52:FD:54:6B': { name: 'Work-Laptop', ipv4: '192.168.1.222' }
    },
    leases: { dhcp_leases: [] },
    assoc: {},
    wifiOk: true,
    arp: [],
    scope
  });

  assert.deepEqual(
    clients.map((c) => ({ ip: c.ip, band: c.band })),
    [{ ip: '192.168.1.222', band: 'wired' }]
  );
});

test('Dumb AP with default route on lan keeps LAN clients and only excludes self', () => {
  const scope = buildTopologyScope(fixture({
    devStatus: { 'br-lan': { macaddr: 'aa:bb:cc:00:00:02' } },
    ifaceDump: {
      interface: [
        {
          interface: 'lan',
          l3_device: 'br-lan',
          device: 'br-lan',
          'ipv4-address': [{ address: '192.168.1.2', mask: 24 }],
          route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.1.1' }]
        }
      ]
    },
    firewallValues: { lan: { '.type': 'zone', name: 'lan', network: ['lan'] } },
    staIfaces: []
  }));

  const arp = parseArpTable([
    'IP address       HW type     Flags       HW address            Mask     Device',
    '192.168.1.1      0x1         0x2         aa:bb:cc:00:00:01     *        br-lan',
    '192.168.1.50     0x1         0x2         aa:bb:cc:00:00:50     *        br-lan'
  ].join('\n'));

  const clients = resolveClients({
    hints: {
      'AA:BB:CC:00:00:02': { name: 'ap.lan', ipv4: '192.168.1.2' },
      'AA:BB:CC:00:00:50': { name: 'Phone', ipv4: '192.168.1.50' }
    },
    leases: { dhcp_leases: [] },
    assoc: { 'AA:BB:CC:00:00:50': { band: '5', signal: 4, signalDbm: -52, ifname: 'phy0-ap0' } },
    wifiOk: true,
    arp,
    scope
  });

  assert.deepEqual(
    clients.map((c) => ({ ip: c.ip, band: c.band })),
    [
      { ip: '192.168.1.1', band: 'wired' },
      { ip: '192.168.1.50', band: '5' }
    ]
  );
});

test('Guest VLAN wired/wireless clients are kept while PPPoE/WAN upstream is excluded', () => {
  const scope = buildTopologyScope(fixture({
    devStatus: {
      'br-lan': { macaddr: '02:00:00:00:00:01' },
      'eth1': { macaddr: '02:00:00:00:00:02' }
    },
    ifaceDump: {
      interface: [
        {
          interface: 'wan',
          l3_device: 'pppoe-wan',
          device: 'eth1',
          'ipv4-address': [{ address: '198.51.100.2', mask: 32 }],
          route: [{ target: '0.0.0.0', mask: 0, nexthop: '198.51.100.1' }]
        },
        {
          interface: 'lan',
          l3_device: 'br-lan',
          device: 'br-lan',
          'ipv4-address': [{ address: '192.168.1.1', mask: 24 }]
        },
        {
          interface: 'guest',
          l3_device: 'br-guest',
          device: 'br-guest',
          'ipv4-address': [{ address: '192.168.2.1', mask: 24 }]
        }
      ]
    },
    firewallValues: {
      lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
      guest: { '.type': 'zone', name: 'guest', network: ['guest'] },
      wan: { '.type': 'zone', name: 'wan', masq: '1', network: ['wan'] }
    },
    staIfaces: []
  }));

  const arp = parseArpTable([
    'IP address       HW type     Flags       HW address            Mask     Device',
    '198.51.100.1     0x1         0x2         02:99:00:00:00:01     *        eth1',
    '192.168.2.20     0x1         0x2         02:11:22:33:44:55     *        br-guest'
  ].join('\n'));

  const clients = resolveClients({
    hints: {},
    leases: { dhcp_leases: [{ macaddr: '02:11:22:33:44:66', ipaddr: '192.168.1.105', hostname: 'Pixel' }] },
    assoc: { '02:11:22:33:44:66': { band: '24', signal: 3, signalDbm: -63, ifname: 'phy1-ap0' } },
    wifiOk: true,
    arp,
    scope
  });

  assert.deepEqual(
    clients.map((c) => ({ ip: c.ip, band: c.band })),
    [
      { ip: '192.168.2.20', band: 'wired' },
      { ip: '192.168.1.105', band: '24' }
    ]
  );
});

test('Disconnected Wi-Fi phone with unexpired 12h DHCP lease is not shown as Wired when ARP is readable, and .lan suffix is stripped', () => {
  const scope = buildTopologyScope(fixture({
    devStatus: { 'br-lan': { macaddr: '48:8c:78:8a:e4:79' } },
    ifaceDump: {
      interface: [
        {
          interface: 'lan',
          l3_device: 'br-lan',
          device: 'br-lan',
          'ipv4-address': [{ address: '192.168.1.1', mask: 24 }]
        }
      ]
    },
    firewallValues: { lan: { '.type': 'zone', name: 'lan', network: ['lan'] } },
    staIfaces: []
  }));

  const arp = parseArpTable([
    'IP address       HW type     Flags       HW address            Mask     Device',
    '192.168.1.222    0x1         0x2         80:ca:52:fd:54:6b     *        br-lan'
  ].join('\n'));

  const clients = resolveClients({
    hints: {
      '80:CA:52:FD:54:6B': { name: 'Laptop.lan', ipv4: '192.168.1.222' },
      '12:34:56:78:9A:BC': { name: 'OnePlus-13R.lan', ipv4: '192.168.1.140' },
      '12:34:56:78:9A:BD': { name: 'Pixel-9.lan', ipv4: '192.168.1.141' }
    },
    leases: {
      dhcp_leases: [
        { macaddr: '12:34:56:78:9a:bc', ipaddr: '192.168.1.140', hostname: 'OnePlus-13R' },
        { macaddr: '12:34:56:78:9a:bd', ipaddr: '192.168.1.141', hostname: 'Pixel-9' }
      ]
    },
    assoc: {
      '12:34:56:78:9A:BD': { band: '5', signal: 4, signalDbm: -50, ifname: 'phy1-ap0' }
    },
    wifiOk: true,
    arp,
    arpOk: true,
    localDomain: 'lan',
    scope
  });

  assert.deepEqual(
    clients.map((c) => ({ name: c.name, ip: c.ip, band: c.band })),
    [
      { name: 'Laptop', ip: '192.168.1.222', band: 'wired' },
      { name: 'Pixel-9', ip: '192.168.1.141', band: '5' }
    ]
  );

  assert.equal(stripLocalDomain('OnePlus-13R.lan', 'lan'), 'OnePlus-13R');
  assert.equal(stripLocalDomain('nas.home.arpa', 'home.arpa'), 'nas');
  assert.equal(stripLocalDomain('192.168.1.222', 'lan'), '192.168.1.222');
});

test('flux.clients Netlink FDB + neighbor state drops stale disconnected Wi-Fi ghosts while keeping idle wired ports', () => {
  const scope = buildTopologyScope(fixture({
    devStatus: {
      'br-lan': { macaddr: '48:8c:78:8a:e4:79', type: 'bridge', 'bridge-members': ['lan1', 'lan2', 'phy0-ap0', 'phy1-ap0'] },
      'phy0-sta0': { macaddr: '4a:8c:78:8a:e4:7a' }
    },
    ifaceDump: {
      interface: [
        {
          interface: 'wwan',
          l3_device: 'phy0-sta0',
          device: 'phy0-sta0',
          'ipv4-address': [{ address: '192.168.0.123', mask: 24 }],
          route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.0.1' }]
        },
        {
          interface: 'lan',
          l3_device: 'br-lan',
          device: 'br-lan',
          'ipv4-address': [{ address: '192.168.1.1', mask: 24 }]
        }
      ]
    },
    firewallValues: {
      lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
      wan: { '.type': 'zone', name: 'wan', masq: '1', network: ['wwan'] }
    },
    staIfaces: ['phy0-sta0'],
    wifiIfaces: ['phy0-ap0', 'phy1-ap0', 'phy0-sta0']
  }));

  // Phone disconnected from Wi-Fi (so assoc is empty), yet kernel ARP keeps 4 STALE entries on br-lan.
  // Only the laptop (80:CA:52:FD:54:6B) is in the bridge FDB on Ethernet port lan1.
  const clients = resolveClients({
    hints: {
      '80:CA:52:FD:54:6B': { name: 'Laptop.lan', ipv4: '192.168.1.222' },
      '12:34:56:78:9A:03': { name: 'OnePlus-13R.lan', ipv4: '192.168.1.239' }
    },
    leases: {
      dhcp_leases: [{ macaddr: '12:34:56:78:9a:03', ipaddr: '192.168.1.239', hostname: 'OnePlus-13R' }]
    },
    assoc: {},
    wifiOk: true,
    arp: [],
    kernelClients: {
      available: true,
      neighbors: [
        { ip: '192.168.0.1', mac: '74:FE:CE:65:44:0D', dev: 'phy0-sta0', nud: 'reachable' },
        { ip: '192.168.1.222', mac: '80:CA:52:FD:54:6B', dev: 'br-lan', nud: 'stale' },
        { ip: '192.168.1.109', mac: '12:34:56:78:9A:01', dev: 'br-lan', nud: 'stale' },
        { ip: '192.168.1.171', mac: '12:34:56:78:9A:02', dev: 'br-lan', nud: 'stale' },
        { ip: '192.168.1.239', mac: '12:34:56:78:9A:03', dev: 'br-lan', nud: 'stale' }
      ],
      fdb: [
        { mac: '48:8C:78:8A:E4:79', dev: 'br-lan', master: '', local: true },
        { mac: '80:CA:52:FD:54:6B', dev: 'lan1', master: 'br-lan', local: false }
      ]
    },
    localDomain: 'lan',
    scope
  });

  assert.deepEqual(
    clients.map((c) => ({ name: c.name, ip: c.ip, band: c.band })),
    [{ name: 'Laptop', ip: '192.168.1.222', band: 'wired' }]
  );
});

test('Non-bridged LAN (x86 VM without FDB) keeps reachable neighbors and drops stale entries', () => {
  const scope = buildTopologyScope(fixture({
    devStatus: { eth0: { macaddr: '02:00:00:00:00:01' } },
    ifaceDump: {
      interface: [
        { interface: 'lan', l3_device: 'eth0', device: 'eth0', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] }
      ]
    },
    firewallValues: { lan: { '.type': 'zone', name: 'lan', network: ['lan'] } }
  }));

  const clients = resolveClients({
    hints: {},
    leases: { dhcp_leases: [] },
    assoc: {},
    wifiOk: true,
    arp: [],
    kernelClients: {
      available: true,
      neighbors: [
        { ip: '192.168.1.50', mac: '02:11:22:33:44:50', dev: 'eth0', nud: 'reachable' },
        { ip: '192.168.1.51', mac: '02:11:22:33:44:51', dev: 'eth0', nud: 'stale' }
      ],
      fdb: []
    },
    scope
  });

  assert.deepEqual(
    clients.map((c) => ({ ip: c.ip, band: c.band })),
    [{ ip: '192.168.1.50', band: 'wired' }]
  );
});

// HW-97: after a rename the device still announced its old name, and Flux went on showing that one.
test('the name saved on the router wins over what the device calls itself', () => {
  const saved = savedDeviceNames(
    fixture({
      a: { '.type': 'host', mac: 'aa:00:00:00:00:01', name: 'Kids-Tablet' },
      b: { '.type': 'host', mac: ['AA:00:00:00:00:02', 'AA:00:00:00:00:03'], name: 'Laptop' },
      c: { '.type': 'host', mac: 'AA:00:00:00:00:04', ip: '192.168.1.14' },
      lan: { '.type': 'dhcp', name: 'no-host', mac: 'AA:00:00:00:00:05' }
    })
  );
  assert.deepEqual(
    [...saved],
    [
      ['AA:00:00:00:00:01', 'Kids-Tablet'],
      ['AA:00:00:00:00:02', 'Laptop'],
      ['AA:00:00:00:00:03', 'Laptop']
    ]
  );
  const macs = ['AA:00:00:00:00:01', 'AA:00:00:00:00:04'];
  const clients = resolveClients({
    hints: Object.fromEntries(macs.map((m, i) => [m, { name: `hint-${i}`, ipaddrs: [`192.168.1.1${i}`] }])),
    leases: { dhcp_leases: macs.map((macaddr, i) => ({ macaddr, ipaddr: `192.168.1.1${i}`, hostname: `lease-${i}` })) },
    assoc: Object.fromEntries(macs.map((m) => [m, { band: '5' as const, signal: 3, signalDbm: -55, ifname: 'phy1-ap0' }])),
    wifiOk: true,
    arp: [],
    scope: buildTopologyScope(fixture({ wifiIfaces: ['phy1-ap0'] })),
    savedNames: saved
  });
  assert.deepEqual(Object.fromEntries(clients.map((c) => [c.mac, c.name])), {
    'AA:00:00:00:00:01': 'Kids-Tablet',
    'AA:00:00:00:00:04': 'hint-1'
  });
});

test('a device on an access point\'s Wi-Fi is not wired: best heard entry, bad entries ignored, own Wi-Fi first', () => {
  const scope = buildTopologyScope({});
  const mac = (n: number) => `52:E3:31:00:00:0${n}`;
  const run = (ap_wifi: { mac: string; ap: string; freq?: number; signal?: number }[], wifi_seen?: string[]) =>
    resolveClients({
      hints: {},
      leases: { dhcp_leases: [1, 2, 3, 4].map((n) => ({ macaddr: mac(n), ipaddr: `192.168.1.2${n}`, hostname: `d${n}` })) },
      assoc: { [mac(3)]: { band: '5', signal: 4, signalDbm: -50, ifname: 'phy1-ap0' } },
      wifiOk: true,
      arp: [],
      kernelClients: {
        available: true,
        neighbors: [1, 2, 3, 4].map((n) => ({ ip: `192.168.1.2${n}`, mac: mac(n), dev: 'br-lan', nud: 'reachable' as const })),
        fdb: [1, 2, 4].map((n) => ({ mac: mac(n), dev: 'lan2', master: 'br-lan', local: false })),
        ap_wifi,
        wifi_seen
      },
      scope
    });
  const out = run([
    { mac: mac(1).toLowerCase(), ap: '192.168.1.2', freq: 2412, signal: -70 },
    { mac: mac(1), ap: '192.168.1.3', freq: 5765, signal: -60 },
    { mac: mac(2), ap: 'not an address', freq: 2412, signal: -40 },
    { mac: mac(3), ap: '192.168.1.2', freq: 2412, signal: -40 },
    { mac: mac(4), ap: '192.168.1.2' }
  ]);
  const by = (n: number) => out.find((c) => c.mac === mac(n));
  assert.deepEqual([by(1)?.band, by(1)?.viaAp, by(1)?.signalDbm, by(1)?.signal], ['5', '192.168.1.3', -60, 3]);
  assert.deepEqual([by(2)?.band, by(2)?.viaAp], ['wired', undefined]);
  assert.deepEqual([by(3)?.band, by(3)?.viaAp, by(3)?.ifname], ['5', undefined, 'phy1-ap0']);
  assert.deepEqual([by(4)?.band, by(4)?.viaAp], ['?', '192.168.1.2'], 'on Wi-Fi, band not told');
  assert.ok(run([]).every((c) => c.mac === mac(3) || c.band === 'wired'));
  // HW-167: for some seconds after a move the access point's word is still on its way.
  const moving = run([], [mac(1).toLowerCase(), mac(3)]);
  const at = (n: number) => moving.find((c) => c.mac === mac(n));
  assert.deepEqual([at(1)?.band, at(1)?.signal], ['?', 0], 'known from Wi-Fi: not called wired');
  assert.equal(at(2)?.band, 'wired');
  assert.equal(at(3)?.band, '5', 'on the Wi-Fi of this router now');
});

test('HW-188: getNeighbors uses flux.clients get when /proc/net/arp is denied by rpcd symlink check', async () => {
  const denied = () => ubusError(6);
  const fromNetlink = createMockRouter({
    handlers: {
      'flux.clients.get': () => ({
        available: true,
        neighbors: [{ ip: '192.168.1.2', mac: 'aa:bb:cc:dd:ee:02', dev: 'br-lan', nud: 'reachable' }],
        fdb: []
      }),
      'file.read': denied
    }
  });
  try {
    assert.deepEqual(await getNeighbors(), [
      { ip: '192.168.1.2', mac: 'AA:BB:CC:DD:EE:02', dev: 'br-lan', state: 'reachable' }
    ]);
  } finally {
    fromNetlink.restore();
  }

  const fallback = createMockRouter({
    handlers: { 'flux.clients.get': () => ubusError(3) },
    files: {
      '/proc/net/arp':
        'IP address HW type Flags HW address Mask Device\n192.168.1.9 0x1 0x2 02:00:00:00:00:09 * br-lan\n192.168.1.8 0x1 0x0 00:00:00:00:00:00 * br-lan\n'
    }
  });
  try {
    assert.deepEqual(await getNeighbors(), [
      { ip: '192.168.1.9', mac: '02:00:00:00:00:09', dev: 'br-lan', state: 'reachable' }
    ]);
  } finally {
    fallback.restore();
  }

  const bothFail = createMockRouter({
    handlers: { 'flux.clients.get': () => ubusError(3), 'file.read': denied }
  });
  try {
    await assert.rejects(getNeighbors());
  } finally {
    bothFail.restore();
  }
});
