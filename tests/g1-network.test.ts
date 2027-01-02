// Phase 3 correctness fixes for the network group (C-08 ... C-22): AP mode, LAN/DNS, IPv6, WAN, DDNS, Dual WAN.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSource } from './helpers/source';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  applyRouterMode,
  applyWiredAp,
  finalizeApServices,
  loadApState,
  wiredApAddressProblem
} from '../src/lib/apMode';
import { saveDnsCfg, saveLan, addLocalDomain, lanProblem, type DnsCfg } from '../src/lib/lan';
import { ipv6WanStatus, loadIpv6, loadIpv6Status, saveIpv6 } from '../src/lib/ipv6';
import { stageWan, wanDeviceChoices, wanProblem, type WanCfg } from '../src/lib/wan';
import { addDdns, loadDdns, setDdnsEnabled, ddnsProblem } from '../src/lib/ddns';
import { loadDualWan, saveDualWan } from '../src/lib/dualwan';

const src = (f: string) => readSource(f);

const apNetwork = (lan: Record<string, unknown>) => ({
  cfg_br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'] },
  lan: { '.type': 'interface', proto: 'static', device: 'br-lan', ...lan },
  wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1' },
  wan6: { '.type': 'interface', proto: 'dhcpv6' }
});

// C-08: AP mode removed ip6assign and set ndp=disabled; Router mode never put them back.
test('C-08 Router mode restores ip6assign and clears ndp that AP mode changed', async () => {
  const router = createMockRouter({
    uci: {
      network: apNetwork({ ipaddr: '192.168.1.2', netmask: '255.255.255.0' }),
      dhcp: { lan: { '.type': 'dhcp', ignore: '1', ra: 'disabled', dhcpv6: 'disabled', ndp: 'disabled' } }
    },
    handlers: { 'rc.list': () => ({}), 'network.interface.dump': () => ({ interface: [] }) }
  });
  try {
    const st = await loadApState();
    await applyRouterMode(st, '192.168.1.1', '255.255.255.0');
    assert.equal(router.uci.network.lan.ip6assign, '60');
    assert.equal(router.uci.dhcp.lan.ndp, undefined);
    assert.equal(router.uci.dhcp.lan.ra, 'server');
  } finally {
    router.restore();
  }
});

// C-09: Router mode flattened the 25.12 CIDR list to ipaddr+netmask.
test('C-09 Router mode keeps the CIDR address list (extra LAN addresses survive)', async () => {
  const router = createMockRouter({
    uci: {
      network: apNetwork({ ipaddr: ['192.168.1.2/24', '10.9.9.1/24'] }),
      dhcp: { lan: { '.type': 'dhcp', ignore: '1' } }
    },
    handlers: { 'rc.list': () => ({}), 'network.interface.dump': () => ({ interface: [] }) }
  });
  try {
    const st = await loadApState();
    await applyRouterMode(st, '192.168.1.1', '255.255.255.0');
    assert.deepEqual(router.uci.network.lan.ipaddr, ['192.168.1.1/24', '10.9.9.1/24']);
    assert.equal(router.uci.network.lan.netmask, undefined);
  } finally {
    router.restore();
  }
});

// C-10: a wired-AP change to an automatic address cannot be confirmed.
test('C-10 Wired AP with an automatic address is blocked with a message', () => {
  assert.match(wiredApAddressProblem('dhcp'), /fixed IP/i);
  assert.equal(wiredApAddressProblem('static'), '');
  const ap = src('src/screens/AccessPoint.svelte');
  assert.ok(
    /export async function submitWired\([\s\S]*?wiredApAddressProblem\(f\.lanProto\)[\s\S]*?await deps\.applyWiredAp\(/.test(ap)
  );
});

// C-11: noresolv was forced on and only plain IPv4 servers were accepted.
test('C-11 saveDnsCfg keeps the loaded noresolv and accepts dnsmasq server syntax', async () => {
  const router = createMockRouter({ uci: { dhcp: { cfg01: { '.type': 'dnsmasq', noresolv: '0' } } } });
  const base: DnsCfg = {
    id: 'cfg01',
    domain: 'lan',
    rebindProtection: true, rebindDomains: [],
    boguspriv: true,
    authoritative: false,
    logqueries: false,
    servers: ['127.0.0.1#5053', '/corp.example/10.0.0.53', '2606:4700:4700::1111'],
    noresolv: false
  };
  try {
    await saveDnsCfg(base);
    assert.equal(router.uci.dhcp.cfg01.noresolv, '0');
    assert.deepEqual(router.uci.dhcp.cfg01.server, base.servers);
    await saveDnsCfg({ ...base, noresolv: true, servers: ['1.1.1.1'] });
    assert.equal(router.uci.dhcp.cfg01.noresolv, '1');
    await assert.rejects(() => saveDnsCfg({ ...base, servers: ['1.1.1.1; reboot'] }), /not a valid DNS/);
    const lan = src('src/screens/Lan.svelte');
    assert.ok(lan.includes('validate={isDnsmasqServer}') && lan.includes('!isDnsmasqServer(s)'));
  } finally {
    router.restore();
  }
});

// C-12: hardcoded section names, guessed defaults on a failed read, RA and DHCPv6 merged.
test('C-12 IPv6 resolves its sections, fails on a read error and keeps RA/DHCPv6 separate', async () => {
  const router = createMockRouter({
    uci: {
      network: { wan_v6: { '.type': 'interface', proto: 'dhcpv6' } },
      dhcp: { lan_dhcp: { '.type': 'dhcp', interface: 'lan', ra: 'server', dhcpv6: 'hybrid' } }
    }
  });
  try {
    const cfg = await loadIpv6();
    assert.equal(cfg.hasWan6, true);
    assert.equal(cfg.lanMode, 'custom');
    await saveIpv6({ ...cfg, wanEnabled: false });
    assert.equal(router.uci.network.wan_v6.disabled, '1');
    assert.equal(router.uci.dhcp.lan_dhcp.dhcpv6, 'hybrid'); // untouched
    assert.equal(router.uci.dhcp.lan_dhcp.ra, 'server');
    await saveIpv6({ ...cfg, lanMode: 'relay' });
    assert.equal(router.uci.dhcp.lan_dhcp.ra, 'relay');
    assert.equal(router.uci.dhcp.wan_v6.master, '1');
    router.handlers['uci.get'] = () => ubusError(7);
    await assert.rejects(() => loadIpv6());
    await assert.rejects(() => saveIpv6({ ...cfg, lanMode: 'server' }));
  } finally {
    router.restore();
  }
});

// C-13 / C-14 / C-21: screens (no component test setup, source-level checks).
test('C-13/C-14/C-21 screens re-read before success, show the real error and clean up', () => {
  const ipv6 = src('src/screens/Ipv6.svelte');
  assert.ok(/await saveIpv6\(cfg\);\s*await load\(\)/.test(ipv6) && ipv6.includes('e.message'));
  const dual = src('src/screens/DualWan.svelte');
  assert.ok(dual.indexOf('await load()') < dual.indexOf("toast(mode === 'off'"));
  const ddns = src('src/screens/Ddns.svelte');
  assert.ok(ddns.indexOf('await load()') < ddns.indexOf("toast('DDNS entry added')"));
  assert.ok(/onKeep: \(\) => \{[\s\S]*?void load\(\)/.test(src('src/screens/Lan.svelte')));
  const wan = src('src/screens/Wan.svelte');
  assert.ok(wan.includes('clearTimeout(reconnectTimer)') && wan.includes('if (!dirty) void load()'));
  assert.ok(wan.includes("getExternalConflictWarning(['network'])"));
});

// C-15: the checks were only in the screens.
test('C-15 libs reject invalid input themselves', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
        wan: { '.type': 'interface', proto: 'dhcp' }
      },
      dhcp: { lan: { '.type': 'dhcp', start: '100', limit: '150', leasetime: '12h' } },
      ddns: {},
      mwan3: {}
    },
    handlers: {
      'network.interface.dump': () => ({ interface: [] }),
      'flux.mesh.status': () => ({ role: 'standalone' })
    }
  });
  const lan = {
    ipaddr: '192.168.9.1',
    netmask: '255.255.255.0',
    dhcp: true,
    start: '100',
    limit: '150',
    leasetime: '12h',
    dhcpDnsOption: ''
  };
  const wan: WanCfg = {
    proto: 'static',
    username: '',
    password: '',
    ipaddr: 'x',
    netmask: '255.255.255.0',
    gateway: '1.2.3.4',
    peerdns: true,
    dns: '',
    device: 'eth1',
    vlanId: '',
    macaddr: '',
    mtu: ''
  };
  try {
    assert.ok(lanProblem({ ...lan, ipaddr: 'nope' }));
    await assert.rejects(() => saveLan({ ...lan, leasetime: '12 hours' }), /Lease time/);
    await assert.rejects(() => addLocalDomain('bad host!', '1.2.3.4'));
    assert.ok(wanProblem(wan));
    await assert.rejects(() => stageWan(wan), /valid IP address/);
    await assert.rejects(() => stageWan({ ...wan, proto: 'dhcp', mtu: '12' }), /MTU/);
    assert.ok(ddnsProblem({ name: '', provider: 'duckdns.org', hostname: 'not a host', username: '', password: '' }));
    await assert.rejects(() =>
      addDdns({ name: '', provider: 'duckdns.org', hostname: 'host;rm', username: '', password: '' })
    );
    await assert.rejects(() => setDdnsEnabled('bad id!', true));
    await assert.rejects(() => saveDualWan('failover', 'wan', 'wan'), /different/);
    await assert.rejects(() => saveDualWan('failover', 'wan', 'b ad'), /Invalid interface/);
    await assert.rejects(
      () => saveDualWan('failover', 'wan', 'wanb', { trackIps: ['8.8.8.8', 'zzz'] }),
      /health-check/
    );
    assert.ok(!router.calls.some((c) => c.object === 'uci' && c.method === 'apply'));
  } finally {
    router.restore();
  }
});

// C-16: section name from the hostname could be uppercase or a duplicate; interface hardcoded to wan.
test('C-16 addDdns lowercases, never overwrites, and uses the resolved WAN section', async () => {
  const router = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', proto: 'static' }, uplink: { '.type': 'interface', proto: 'dhcp' } },
      ddns: {}
    },
    handlers: { 'network.interface.dump': () => ({ interface: [] }) }
  });
  try {
    const d = { name: '', provider: 'duckdns.org', hostname: 'Home.DuckDNS.org', username: 'u', password: 'p' };
    await addDdns(d);
    await addDdns(d);
    assert.deepEqual(Object.keys(router.uci.ddns).sort(), ['home_duckdns_org', 'home_duckdns_org_2']);
    assert.equal(router.uci.ddns.home_duckdns_org.interface, 'uplink');
    assert.equal(router.uci.ddns.home_duckdns_org.ip_network, 'uplink');
  } finally {
    router.restore();
  }
});

// C-17: any read error was reported as "not installed".
test('C-17 DDNS / Dual WAN report real read errors instead of "not installed"', async () => {
  const router = createMockRouter({ uci: { network: { wan: { '.type': 'interface', proto: 'dhcp' } } } });
  try {
    assert.equal((await loadDdns()).installed, false);
    assert.equal((await loadDualWan()).installed, false);
    router.handlers['uci.get'] = () => ubusError(6);
    await assert.rejects(() => loadDdns());
    await assert.rejects(() => loadDualWan());
  } finally {
    router.restore();
  }
});

// C-18: dhcpv6 interfaces offered with family ipv4; track IPs fixed.
test('C-18 Dual WAN excludes IPv6 interfaces and uses configurable health-check addresses', async () => {
  const router = createMockRouter({
    stats: { '/usr/sbin/mwan3': { type: 'file' } }, // U-PKG: mwan3 installed
    uci: {
      network: {
        wan: { '.type': 'interface', proto: 'dhcp' },
        wanb: { '.type': 'interface', proto: 'dhcp' },
        wan6: { '.type': 'interface', proto: 'dhcpv6' }
      },
      mwan3: {}
    }
  });
  try {
    const st = await loadDualWan();
    assert.deepEqual(
      st.candidates.map((c) => c.name),
      ['wan', 'wanb']
    );
    await saveDualWan('failover', 'wan', 'wanb', { trackIps: ['9.9.9.9', '2606:4700:4700::1111'] });
    assert.deepEqual(router.uci.mwan3.wan.track_ip, ['9.9.9.9', '2606:4700:4700::1111']);
    assert.equal((await loadDualWan()).trackIps, '9.9.9.9 2606:4700:4700::1111');
  } finally {
    router.restore();
  }
});

// C-19: device picker allowed the LAN bridge and its ports.
test('C-19 WAN device choices exclude the LAN bridge and its ports', () => {
  const net = {
    lan: { '.type': 'interface', device: 'br-lan' },
    br: { '.type': 'device', name: 'br-lan', ports: ['lan1', 'lan2'] }
  };
  assert.deepEqual(wanDeviceChoices(['br-lan', 'lan1', 'eth1', 'eth2'], net, 'eth1'), ['eth1', 'eth2']);
  assert.deepEqual(wanDeviceChoices(['lan1'], net, 'lan1'), ['lan1']); // the current device is never hidden
});

test('HW-178 WAN-07: wanProblem refuses multicast, all-zeros and broadcast cloned MAC addresses', () => {
  const base: WanCfg = {
    proto: 'dhcp', username: '', password: '', ipaddr: '', netmask: '255.255.255.0',
    gateway: '', peerdns: true, dns: '', device: 'eth1', vlanId: '', macaddr: '', mtu: ''
  };
  assert.equal(wanProblem({ ...base, macaddr: '02:48:A7:00:00:07' }), '');
  for (const bad of ['03:48:A7:00:00:07', '00:00:00:00:00:00', 'FF:FF:FF:FF:FF:FF', '01:00:5e:00:00:01']) {
    assert.match(wanProblem({ ...base, macaddr: bad }), /unicast|group|zeros|broadcast/i, bad);
  }
});

test('HW-180 WAN-14: wanDeviceChoices excludes live bridge-members (Wi-Fi AP interfaces in br-lan)', () => {
  const net = {
    lan: { '.type': 'interface', device: 'br-lan' },
    br: { '.type': 'device', name: 'br-lan', ports: ['lan1', 'lan2'] }
  };
  const fn = wanDeviceChoices as (
    names: string[],
    netVals: Record<string, Record<string, unknown>>,
    current: string,
    liveMembers?: string[]
  ) => string[];
  assert.deepEqual(
    fn(['br-lan', 'lan1', 'phy0-ap0', 'phy1-ap0', 'eth1'], net, 'eth1', ['lan1', 'lan2', 'phy0-ap0', 'phy1-ap0']),
    ['eth1']
  );
  assert.deepEqual(fn(['phy0-ap0', 'eth1'], net, 'phy0-ap0', ['phy0-ap0']), ['phy0-ap0', 'eth1']);
});

test('HW-181 WAN-03: stageWan updates wan6.device when it followed the old WAN device (and leaves @wan alone)', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
        wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1' },
        wan6: { '.type': 'interface', proto: 'dhcpv6', device: 'eth1' }
      }
    },
    handlers: { 'network.interface.dump': () => ({ interface: [] }) }
  });
  try {
    const base: WanCfg = {
      iface: 'wan', proto: 'dhcp', username: '', password: '', ipaddr: '', netmask: '255.255.255.0',
      gateway: '', peerdns: true, dns: '', device: 'eth1', vlanId: '35', macaddr: '', mtu: ''
    };
    await stageWan(base);
    assert.equal(router.uci.network.wan.device, 'eth1.35');
    assert.equal(router.uci.network.wan6.device, 'eth1.35');
    await stageWan({ ...base, vlanId: '' });
    assert.equal(router.uci.network.wan.device, 'eth1');
    assert.equal(router.uci.network.wan6.device, 'eth1');
    router.uci.network.wan6.device = '@wan';
    await stageWan({ ...base, vlanId: '35' });
    assert.equal(router.uci.network.wan6.device, '@wan', 'alias already follows wan');
    router.uci.network.wan6.device = 'eth2';
    await stageWan({ ...base, vlanId: '' });
    assert.equal(router.uci.network.wan6.device, 'eth2', 'independent wan6 port left untouched');
  } finally {
    router.restore();
  }
});

// C-20: service failures were swallowed.
test('C-20 service and restart failures come back as warnings', async () => {
  const router = createMockRouter({
    uci: {
      network: { wan: { '.type': 'interface', proto: 'dhcp' }, wanb: { '.type': 'interface', proto: 'dhcp' } },
      mwan3: {}
    }
  });
  try {
    router.handlers['rc.init'] = () => ubusError(6);
    const w = await finalizeApServices(true);
    assert.equal(w.length, 4);
    assert.match(w[0]!, /odhcpd/);
    assert.deepEqual(await finalizeApServices(false), []);
    router.handlers['file.exec'] = () => ubusError(6);
    const dw = await saveDualWan('failover', 'wan', 'wanb');
    assert.match(dw[0]!, /mwan3 did not enable/); // HW-46: enable runs first, and a failure stops there
  } finally {
    router.restore();
  }
});

// C-22: hardcoded mobility domain.
test('C-22 fast roaming reuses the mobility domain a radio already has', async () => {
  const router = createMockRouter({
    uci: {
      network: apNetwork({ ipaddr: '192.168.1.1', netmask: '255.255.255.0' }),
      dhcp: { lan: { '.type': 'dhcp' } },
      wireless: {
        radio0: { '.type': 'wifi-device' },
        w0: {
          '.type': 'wifi-iface',
          device: 'radio0',
          mode: 'ap',
          ssid: 'Main',
          encryption: 'sae-mixed',
          key: 'x',
          mobility_domain: 'abcd'
        }
      }
    },
    handlers: { 'rc.list': () => ({}), 'network.interface.dump': () => ({ interface: [] }) }
  });
  try {
    const st = await loadApState();
    await applyWiredAp({
      state: st,
      lanProto: 'static',
      lanIp: '192.168.1.2',
      lanNetmask: '255.255.255.0',
      lanGateway: '',
      lanDns: '',
      includeWanPort: false,
      disableServices: false,
      syncWifi: true,
      wifiSsid: 'Main',
      wifiEncryption: 'sae-mixed',
      wifiKey: 'ValidPass12!',
      fastRoaming: true
    });
    assert.equal(router.uci.wireless.w0.mobility_domain, 'abcd');
  } finally {
    router.restore();
  }
});

// HW-25 / HW-26 (approved 2026-12-23, HIL N2): IPv6 off → on and Relay → Server leave the config as it was.
test('HW-25/HW-26 IPv6 WAN on removes disabled; leaving relay removes the master section it created', async () => {
  const router = createMockRouter({
    uci: {
      network: { wan6: { '.type': 'interface', proto: 'dhcpv6' } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', ra: 'server', dhcpv6: 'server' } }
    }
  });
  try {
    const cfg = await loadIpv6();
    await saveIpv6({ ...cfg, wanEnabled: false });
    assert.equal(router.uci.network.wan6.disabled, '1');
    await saveIpv6({ ...cfg, wanEnabled: true });
    assert.equal('disabled' in router.uci.network.wan6, false, 'HW-25: no disabled 0 left');
    await saveIpv6({ ...cfg, lanMode: 'relay' });
    assert.equal(router.uci.dhcp.wan6?.master, '1');
    await saveIpv6({ ...cfg, lanMode: 'server' });
    assert.equal(router.uci.dhcp.wan6, undefined, 'HW-26: relay master section removed');
    assert.equal(router.uci.dhcp.lan.ndp, undefined);
  } finally {
    router.restore();
  }
});

test('HW-26 a master section holding other settings keeps them; only the relay options go', async () => {
  const router = createMockRouter({
    uci: {
      network: { wan6: { '.type': 'interface', proto: 'dhcpv6' } },
      dhcp: {
        lan: { '.type': 'dhcp', interface: 'lan', ra: 'relay', dhcpv6: 'relay', ndp: 'relay' },
        up6: { '.type': 'dhcp', interface: 'wan6', ignore: '1', master: '1', ra: 'relay', dhcpv6: 'relay', ndp: 'relay', ra_maxinterval: '900' }
      }
    }
  });
  try {
    const cfg = await loadIpv6();
    await saveIpv6({ ...cfg, lanMode: 'server' });
    assert.deepEqual(
      Object.fromEntries(Object.entries(router.uci.dhcp.up6!).filter(([k]) => !k.startsWith('.'))),
      { interface: 'wan6', ignore: '1', ra_maxinterval: '900' }
    );
  } finally {
    router.restore();
  }
});

// U-IPV6-UNSET: odhcpd starts every interface with ra and dhcpv6 disabled (config.c set_interface_defaults,
// the version pinned by openwrt-25.12), so a missing option means off, never "Server".
test('IPv6: a missing ra or dhcpv6 option reads as off, and changing only the WAN switch does not turn it on', async () => {
  const router = createMockRouter({
    uci: {
      network: { wan6: { '.type': 'interface', proto: 'dhcpv6' } },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan' } }
    }
  });
  try {
    const cfg = await loadIpv6();
    assert.equal(cfg.lanMode, 'disabled');
    await saveIpv6({ ...cfg, wanEnabled: false });
    assert.equal(router.uci.dhcp.lan.ra, 'disabled');
    assert.equal(router.uci.dhcp.lan.dhcpv6, 'disabled');

    router.uci.dhcp.lan = { '.type': 'dhcp', interface: 'lan', ra: 'server' };
    const raOnly = await loadIpv6();
    assert.equal(raOnly.lanMode, 'custom', 'RA without DHCPv6 is not full server mode');
    await saveIpv6({ ...raOnly, wanEnabled: true });
    assert.equal(router.uci.dhcp.lan.dhcpv6, undefined, 'custom leaves both options alone');

    router.uci.dhcp.lan = { '.type': 'dhcp', interface: 'lan', dhcpv6: 'server' };
    assert.equal((await loadIpv6()).lanMode, 'custom');
  } finally {
    router.restore();
  }
});

test('IPv6 status: delegated prefix and missing-prefix detection for IP6-01/IP6-02', async () => {
  assert.deepEqual(ipv6WanStatus(null, 'wan6'), {
    delegatedPrefixes: [],
    hasGlobalAddress: false,
    missingPrefix: false
  });
  const withPrefix = {
    interface: [
      {
        interface: 'wan6',
        up: true,
        'ipv4-address': [],
        'ipv6-address': [{ address: '2001:db8:100::2', mask: 64 }],
        'ipv6-prefix': [{ address: '2001:db8:100:40::', mask: 58, assigned: {} }],
        'ipv6-prefix-assignment': [],
        route: [],
        'dns-server': []
      }
    ]
  };
  assert.deepEqual(ipv6WanStatus(withPrefix, 'wan6'), {
    delegatedPrefixes: ['2001:db8:100:40::/58'],
    hasGlobalAddress: true,
    missingPrefix: false
  });
  const noPrefix = {
    interface: [
      {
        interface: 'wan6',
        up: true,
        'ipv4-address': [],
        'ipv6-address': [{ address: '2001:db8:400::2', mask: 64 }],
        'ipv6-prefix': [],
        'ipv6-prefix-assignment': [],
        route: [],
        'dns-server': []
      }
    ]
  };
  assert.deepEqual(ipv6WanStatus(noPrefix, 'wan6'), {
    delegatedPrefixes: [],
    hasGlobalAddress: true,
    missingPrefix: true
  });
  const linkLocalOnly = {
    interface: [
      {
        interface: 'wan6',
        up: true,
        'ipv4-address': [],
        'ipv6-address': [{ address: 'fe80::1', mask: 64 }],
        'ipv6-prefix': [],
        'ipv6-prefix-assignment': [],
        route: [],
        'dns-server': []
      }
    ]
  };
  assert.deepEqual(ipv6WanStatus(linkLocalOnly, 'wan6'), {
    delegatedPrefixes: [],
    hasGlobalAddress: false,
    missingPrefix: false
  });
  const router = createMockRouter({
    uci: { network: { wan6: { '.type': 'interface', proto: 'dhcpv6' } } },
    handlers: { 'network.interface.dump': () => noPrefix }
  });
  try {
    assert.deepEqual(await loadIpv6Status(), {
      delegatedPrefixes: [],
      hasGlobalAddress: true,
      missingPrefix: true
    });
  } finally {
    router.restore();
  }
});
