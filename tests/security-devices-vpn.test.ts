import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { loadDevices, reserveIp, removeReservation, renameDevice, setBlocked, wake, kickClient } from '../src/lib/devices';
import {
  loadFirewall, saveDefaults, saveZone, addForwarding, deleteForwarding,
  loadDmz, setDmz, clearDmz,
  loadPortForwards, addPortForward, savePortForward, deletePortForward,
  loadRules, addRule, saveRule, deleteRule, reorderRules
} from '../src/lib/firewall';
import { loadParental, pauseDevice, scheduleDevice, clearDevice } from '../src/lib/parental';
import { loadProtection, setFeature, refreshProtection, loadAdblockLists, saveAdblockLists } from '../src/lib/protection';
import {
  loadVpn, createWgServer, generatePeerConfig, setWgEnabled, addPeer, deletePeer,
  setOvpnEnabled, deleteOvpn, addOvpnClient, addWgClient, deleteWgClient,
  addPbrPolicy, deletePbrPolicy
} from '../src/lib/vpn';
import { generateWgKeypair } from '../src/lib/wgKeys';
import { loadTailscale, tailscaleUp, tailscaleDown } from '../src/lib/tailscale';
import { overall } from '../src/lib/doctor';
import { runChecks } from '../src/lib/doctorChecks';

test('devices.ts merges online/offline/reserved/blocked clients and executes reserve/rename/block/wake/kick', async () => {
  const router = createMockRouter({
    uci: {
      dhcp: { h1: { '.type': 'host', mac: 'aa:bb:cc:dd:ee:09', ip: '192.168.1.90', name: 'OfflineNAS' } },
      firewall: { b1: { '.type': 'rule', name: 'Block: KidTablet', src_mac: 'aa:bb:cc:dd:ee:02', enabled: '1' } }
    },
    handlers: {
      'luci-rpc.getHostHints': () => ({ 'AA:BB:CC:DD:EE:02': { name: 'KidTablet', ipv4: '192.168.1.102' } }),
      'network.wireless.status': () => ({ radio0: { config: { band: '5g' }, interfaces: [{ mode: 'ap', ifname: 'phy0-ap0' }] } }),
      'hostapd.phy0-ap0.get_clients': () => ({ clients: { 'AA:BB:CC:DD:EE:02': { signal: -58 } } })
    },
    execHandlers: [
      { match: (c) => c === '/usr/bin/etherwake', reply: () => ({ code: 1, stderr: 'not found' }) },
      { match: (c) => c === '/usr/bin/ether-wake', reply: () => ({ code: 0, stdout: '' }) }
    ]
  });
  try {
    const list = await loadDevices();
    assert.equal(list.length, 2);
    assert.equal(list[0].blocked, true); // blocked sorts first
    assert.equal(list[1].online, false);

    await reserveIp('aa:bb:cc:dd:ee:02', '192.168.1.102', 'Kid Tablet!', null);
    await renameDevice('aa:bb:cc:dd:ee:09', 'Home NAS', 'h1');
    await setBlocked('aa:bb:cc:dd:ee:09', 'Home NAS', true, null);
    await setBlocked('aa:bb:cc:dd:ee:02', 'KidTablet', false, 'b1');
    await removeReservation('h1');

    await assert.rejects(() => wake('bad-mac'), /Invalid MAC/);
    await wake('aa:bb:cc:dd:ee:02');
    assert.ok(router.calls.some((c) => c.object === 'file' && c.method === 'exec' && c.params.command === '/usr/bin/ether-wake'));

    await kickClient('phy0-ap0', 'aa:bb:cc:dd:ee:02');
    assert.ok(router.calls.some((c) => c.object === 'hostapd.phy0-ap0' && c.method === 'del_client'));
  } finally {
    router.restore();
  }
});

test('firewall.ts handles defaults (fw4 offload), zones, DMZ, port forwards, traffic rules & ordering', async () => {
  const router = createMockRouter({
    uci: {
      firewall: {
        '@defaults[0]': { '.type': 'defaults', synflood_protect: '1', drop_invalid: '1', flow_offloading: '0', flow_offloading_hw: '0' },
        lan: { '.type': 'zone', name: 'lan', input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT', network: ['lan'] },
        wan: { '.type': 'zone', name: 'wan', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1', network: ['wan'] },
        fwd0: { '.type': 'forwarding', src: 'lan', dest: 'wan' },
        pf1: { '.type': 'redirect', name: 'HTTP', target: 'DNAT', proto: ['tcp', 'udp'], src_dport: '80', dest_ip: '192.168.1.50' },
        r_block: { '.type': 'rule', name: 'Block: Laptop', src: 'lan', dest: 'wan', target: 'REJECT' },
        r_user: { '.type': 'rule', name: 'Allow-SSH', src: 'wan', dest: 'lan', proto: 'tcp', dest_port: '22', target: 'ACCEPT' }
      }
    }
  });
  try {
    const fw = await loadFirewall();
    assert.equal(fw.zones.length, 2);
    await saveDefaults({ ...fw.defaults!, flowOffload: true, hwOffload: true });
    assert.equal(router.uci.firewall['@defaults[0]'].flow_offloading_hw, '1');

    await saveZone({ ...fw.zones[1], input: 'DROP' });
    await addForwarding('lan', 'wan');
    await deleteForwarding('fwd0');

    // DMZ
    assert.equal((await loadDmz()).enabled, false);
    await setDmz('192.168.1.88');
    assert.equal((await loadDmz()).host, '192.168.1.88');
    await clearDmz();
    assert.equal((await loadDmz()).enabled, false);

    // Port forwards exclude DMZ
    const pfs = await loadPortForwards();
    assert.equal(pfs.length, 1);
    assert.equal(pfs[0].proto, 'tcp udp');
    await addPortForward({ name: 'MC', proto: 'tcp', port: '25565', destPort: '', destIp: '192.168.1.60', srcIp: '', reflection: true });
    await savePortForward({ ...pfs[0], srcIp: '' });
    await deletePortForward('pf1');

    // Traffic rules exclude Block:/Parental:
    const rules = await loadRules();
    assert.equal(rules.length, 1);
    await addRule({ name: 'Deny-Telnet', src: 'wan', dest: '', proto: 'tcp', destPort: '23', target: 'DROP', enabled: true, srcMac: '', srcIp: '', srcPort: '' });
    await saveRule({ ...rules[0], proto: 'all', destPort: '' });
    await reorderRules(['r_user']);
    await deleteRule('r_user');
  } finally {
    router.restore();
  }
});

test('parental.ts supports pause, daytime schedule, and overnight split schedule', async () => {
  const router = createMockRouter({ uci: { firewall: {} } });
  try {
    await pauseDevice('AA:BB:CC:DD:EE:01', 'TV');
    let map = await loadParental();
    assert.equal(map['AA:BB:CC:DD:EE:01'].mode, 'paused');

    // Overnight 22:00 -> 07:00 splits into two rules
    await scheduleDevice('AA:BB:CC:DD:EE:01', 'TV', ['Mon', 'Tue'], '22:00', '07:00', map['AA:BB:CC:DD:EE:01'].ids);
    map = await loadParental();
    assert.equal(map['AA:BB:CC:DD:EE:01'].mode, 'scheduled');
    assert.equal(map['AA:BB:CC:DD:EE:01'].ids.length, 2);
    assert.equal(map['AA:BB:CC:DD:EE:01'].to, '07:00');

    // Daytime 09:00 -> 17:00 uses single rule
    await scheduleDevice('AA:BB:CC:DD:EE:01', 'TV', ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], '09:00', '17:00', map['AA:BB:CC:DD:EE:01'].ids);
    map = await loadParental();
    assert.equal(map['AA:BB:CC:DD:EE:01'].ids.length, 1);

    await clearDevice(map['AA:BB:CC:DD:EE:01'].ids);
    assert.deepEqual(await loadParental(), {});
  } finally {
    router.restore();
  }
});

test('protection.ts reads adblock/banip/AdGuard Home and manages allow/block lists', async () => {
  const router = createMockRouter({
    stats: { '/usr/bin/adblock.sh': { type: 'file' }, '/usr/bin/banip-service.sh': { type: 'file' }, '/usr/bin/AdGuardHome': { type: 'file' } }, // HW-40: packages installed
    uci: {
      adblock: { global: { '.type': 'adblock', adb_enabled: '1' } },
      adguardhome: { config: { '.type': 'adguardhome', enabled: '1' } }
    },
    files: {
      '/etc/adblock/adblock.allowlist': 'example.com\n',
      '/etc/adblock/adblock.blacklist': 'ads.example\n'
    }
  });
  try {
    const feats = await loadProtection();
    assert.equal(feats.find((f) => f.id === 'adblock')?.installed, true);
    assert.equal(feats.find((f) => f.id === 'banip')?.installed, false);
    assert.equal(feats.find((f) => f.id === 'adguardhome')?.installed, true);

    await setFeature(feats[0], false);
    assert.equal(router.uci.adblock.global.adb_enabled, '0');
    await refreshProtection('adblock');

    const lists = await loadAdblockLists();
    assert.equal(lists.allow, 'example.com\n');
    await saveAdblockLists('good.com\n', 'bad.com\n');
    assert.equal(router.files['/etc/adblock/adblock.blacklist'], 'bad.com\n');
  } finally {
    router.restore();
  }
});

test('wgKeys + vpn.ts generate RFC7748 keys, manage WG server/client/peers, OpenVPN, and PBR', async () => {
  const kp = generateWgKeypair();
  assert.equal(Buffer.from(kp.privateKey, 'base64').length, 32);
  assert.equal(Buffer.from(kp.publicKey, 'base64').length, 32);
  assert.notEqual(kp.privateKey, kp.publicKey);

  const router = createMockRouter({
    stats: { '/lib/netifd/proto/wireguard.sh': { type: 'file' }, '/etc/init.d/pbr': { type: 'file' } }, // HW-33: WireGuard installed; U-PKG: pbr installed
    uci: {
      network: {},
      firewall: {
        lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
        wan: { '.type': 'zone', name: 'wan', network: ['wan'] }
      },
      openvpn: { home_ovpn: { '.type': 'openvpn', name: 'Office', client: '1', enabled: '1' } },
      pbr: {}
    },
    execHandlers: [
      {
        match: (cmd) => cmd.endsWith('wg'),
        reply: (_cmd, args) => {
          if (args.includes('dump')) throw new Error('must never call wg show all dump');
          if (args.includes('public-key')) return { code: 0, stdout: `wg0\t${kp.publicKey}\n` };
          if (args.includes('latest-handshakes')) return { code: 0, stdout: 'wg0\txTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=\t1700000000\n' };
          if (args.includes('transfer')) return { code: 0, stdout: 'wg0\txTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=\t1024\t2048\n' };
          return { code: 1, stdout: '' };
        }
      }
    ]
  });
  try {
    const srv = await createWgServer('10.66.66.1/24', '51820');
    assert.equal(Buffer.from(srv.publicKey, 'base64').length, 32);
    assert.ok(router.uci.firewall.lan.network!.includes('wg0'));

    await addPeer('wg0', 'Phone', 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=', '10.66.66.2/32');
    const st = await loadVpn();
    assert.equal(st.wg[0].role, 'server');
    assert.equal(st.wg[0].peers[0].rxBytes, 1024);
    assert.equal(st.ovpn[0].role, 'client');
    assert.equal(st.pbrInstalled, true);

    const conf = generatePeerConfig({
      clientPrivateKey: kp.privateKey, clientIp: '10.66.66.2/32',
      serverPublicKey: srv.publicKey, endpointHost: 'vpn.example.com', listenPort: '51820'
    });
    assert.match(conf, /AllowedIPs = 0\.0\.0\.0\/0/);

    await addWgClient('WorkVPN', `[Interface]\nPrivateKey = ${kp.privateKey}\nAddress = 10.7.0.2/32\n[Peer]\nPublicKey = ${kp.publicKey}\nEndpoint = [2001:db8::1]:51820\nAllowedIPs = 0.0.0.0/0`);
    assert.ok(router.uci.firewall.wan.network!.includes('vpnc_workvpn'));
    await deleteWgClient('vpnc_workvpn');
    assert.equal(router.uci.network.vpnc_workvpn, undefined);

    await setWgEnabled('wg0', false);
    await deletePeer(st.wg[0].peers[0].id);
    await addOvpnClient('Mullvad SE', 'client\ndev tun\n');
    assert.equal(router.files['/etc/openvpn/mullvad_se.ovpn'], 'client\ndev tun\n');
    await setOvpnEnabled('home_ovpn', false);
    await deleteOvpn('home_ovpn');

    await addPbrPolicy('NAS via WAN', '192.168.1.50', 'wan');
    const pbrId = (await loadVpn()).pbrPolicies[0].id;
    await deletePbrPolicy(pbrId);
  } finally {
    router.restore();
  }
});

test('tailscale.ts parses status JSON, handles needslogin URL, and surfaces ACL/missing errors', async () => {
  const router = createMockRouter({
    stats: { '/usr/sbin/tailscale': { type: 'file' } }, // U-PKG: the CLI is exec'd by its absolute path
    execHandlers: [
      {
        match: (c, a) => c === '/usr/sbin/tailscale' && a[0] === 'status',
        reply: () => ({
          code: 0,
          stdout: JSON.stringify({
            BackendState: 'Running',
            CurrentTailnet: { Name: 'home.ts.net' },
            Self: { HostName: 'router', TailscaleIPs: ['fd7a::1', '100.64.0.1'], OS: 'linux', Online: true },
            Peer: { node1: { HostName: 'laptop', TailscaleIPs: ['100.64.0.2'], OS: 'macOS', Online: true } }
          })
        })
      },
      {
        match: (c, a) => c === '/usr/sbin/tailscale' && a[0] === 'up',
        reply: () => ({ code: 1, stdout: '', stderr: 'To authenticate, visit:\nhttps://login.tailscale.com/a/abc123\n' })
      },
      {
        match: (c, a) => c === '/usr/sbin/tailscale' && a[0] === 'down',
        reply: () => ({ code: 0, stdout: '' })
      }
    ]
  });
  try {
    const st = await loadTailscale();
    assert.equal(st.installed, true);
    assert.equal(st.state, 'running');
    assert.equal(st.selfIp, '100.64.0.1');
    assert.equal(st.peers.length, 2);

    const up = await tailscaleUp();
    assert.equal(up.authUrl, 'https://login.tailscale.com/a/abc123');
    await tailscaleDown();

    router.handlers['file.exec'] = () => ubusError(6);
    const denied = await loadTailscale();
    assert.equal(denied.installed, false);
    assert.match(denied.reason, /access rules/i);
  } finally {
    router.restore();
  }
});

test('doctor.ts reports WAN/CGNAT, memory pressure, wired-only, and syslog error findings', async () => {
  const router = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [{ interface: 'wan', up: true, proto: 'dhcp', 'ipv4-address': [{ address: '100.64.0.5' }], 'dns-server': ['1.1.1.1'] }]
      }),
      'system.info': () => ({ uptime: 100, memory: { total: 1000, available: 50 } }), // 95% used -> warn
      'network.wireless.status': () => ({}), // wired-only
      'log.read': () => ({ log: [{ time: 1, priority: 3, source: 0, msg: 'kernel err' }] })
    },
    fetchRoutes: [
      {
        match: (url) => url.includes('api.ipify.org'),
        respond: () => new Response(JSON.stringify({ ip: '203.0.113.10' }), { status: 200 })
      }
    ]
  });
  try {
    const findings = await runChecks();
    assert.equal(findings.some((f) => f.id === 'cgnat' && f.severity === 'warn'), true);
    assert.equal(findings.some((f) => f.id === 'mem' && f.severity === 'warn'), true);
    assert.equal(findings.some((f) => f.id === 'wifi' && f.severity === 'ok'), true);
    assert.equal(findings.some((f) => f.id === 'log' && f.severity === 'warn'), true);
    assert.equal(overall(findings), 'warn');
  } finally {
    router.restore();
  }
});
