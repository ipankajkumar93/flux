import test from 'node:test';
import assert from 'node:assert/strict';
import { readSource } from './helpers/source';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  loadDevices, loadBlockedByMac, countDeviceControlFlags,
  reserveIp, removeReservation, renameDevice, setBlocked, wake, kickClient, getDeviceStatusBadges
} from '../src/lib/devices';
import { loadParental } from '../src/lib/parental';
import { loadBandwidthState } from '../src/lib/bandwidth';
import { mockCall } from '../src/lib/mockUbus';
import {
  loadFirewall, saveDefaults, saveZone, addForwarding, deleteForwarding,
  loadDmz, setDmz, clearDmz,
  loadPortForwards, addPortForward, savePortForward, deletePortForward,
  loadRules, addRule, saveRule, deleteRule, reorderRules,
  resolveWanZoneName, assessFirewallRuleRisk, stageWanZone
} from '../src/lib/firewall';
import { loadProtection, setFeature, refreshProtection, loadAdblockLists, saveAdblockLists } from '../src/lib/protection';
import {
  loadVpn, createWgServer, generatePeerConfig, setWgEnabled, addPeer, deletePeer,
  setOvpnEnabled, deleteOvpn, addOvpnClient, addWgClient, deleteWgClient,
  addPbrPolicy, deletePbrPolicy
} from '../src/lib/vpn';
import { loadTailscale, tailscaleUp, tailscaleDown } from '../src/lib/tailscale';

/** A `uci get` reply from the demo mock. */
type UciGetReply = { values: Record<string, Record<string, unknown>> };

test('devices.ts merges online/offline/static/blocked devices, sanitizes hostnames, kicks, wakes with ether-wake fallback', async () => {
  const execLog: { command: string; params: string[] }[] = [];
  const router = createMockRouter({
    uci: {
      dhcp: {
        host_nas: { '.type': 'host', mac: 'AA:BB:CC:00:00:01', ip: '192.168.1.50', name: 'NAS' },
        host_offline: { '.type': 'host', mac: 'AA:BB:CC:00:00:99', ip: '192.168.1.99', name: 'OfflineBox' }
      },
      firewall: {
        blk_1: { '.type': 'rule', name: 'Block: Phone', src: 'lan', dest: 'wan', src_mac: 'AA:BB:CC:00:00:02', target: 'REJECT', enabled: '1' },
        blk_off: { '.type': 'rule', name: 'Block: Old', src: 'lan', dest: 'wan', src_mac: 'AA:BB:CC:00:00:88', target: 'REJECT', enabled: '0' }
      }
    },
    files: {
      '/proc/net/arp': 'IP address HW type Flags HW address Mask Device\n192.168.1.50 0x1 0x2 aa:bb:cc:00:00:01 * br-lan\n192.168.1.20 0x1 0x2 aa:bb:cc:00:00:02 * br-lan\n'
    },
    handlers: {
      'network.wireless.status': () => ({
        radio0: { config: { band: '5g', channel: 36 }, interfaces: [{ mode: 'ap', ifname: 'phy0-ap0' }] }
      }),
      'hostapd.phy0-ap0.get_clients': () => ({
        clients: { 'aa:bb:cc:00:00:02': { signal: -54 } }
      }),
      'luci-rpc.getHostHints': () => ({
        'AA:BB:CC:00:00:02': { name: 'Phone', ipv4: '192.168.1.20' }
      }),
      'luci-rpc.getDHCPLeases': () => ({ dhcp_leases: [] })
    },
    execHandlers: [
      {
        match: (cmd, params) => {
          if (cmd !== '/usr/bin/etherwake') return false;
          execLog.push({ command: cmd, params });
          return true;
        },
        reply: () => ubusError(4) // Force fallback to ether-wake
      },
      {
        match: (cmd, params) => {
          if (cmd !== '/usr/bin/ether-wake') return false;
          execLog.push({ command: cmd, params });
          return true;
        },
        reply: () => ({ code: 0 })
      }
    ]
  });

  try {
    const devs = await loadDevices();
    assert.equal(devs.length, 4);
    // Blocked device ranks first
    assert.equal(devs[0].mac, 'AA:BB:CC:00:00:02');
    assert.equal(devs[0].blocked, true);
    assert.equal(devs[0].ifname, 'phy0-ap0');
    // Offline reservation gets reservedIp + offline state
    const offline = devs.find((d) => d.mac === 'AA:BB:CC:00:00:99');
    assert.equal(offline?.online, false);
    assert.equal(offline?.reservedIp, '192.168.1.99');
    // Disabled block rule stays unblocked
    assert.equal(devs.find((d) => d.mac === 'AA:BB:CC:00:00:88')?.blocked, false);

    // Reserve + sanitize hostname + avoid MAC-as-hostname
    await reserveIp('aa:bb:cc:00:00:02', '192.168.1.20', 'Kid Phone!!', null);
    const addedHost = Object.values(router.uci.dhcp ?? {}).find((s) => s['.type'] === 'host' && s.mac === 'AA:BB:CC:00:00:02');
    assert.equal(addedHost!.name, 'Kid-Phone');

    await reserveIp('aa:bb:cc:00:00:03', '192.168.1.30', '', null);
    const anonHost = Object.values(router.uci.dhcp ?? {}).find((s) => s['.type'] === 'host' && s.mac === 'AA:BB:CC:00:00:03');
    assert.equal(anonHost!.name, undefined);

    await reserveIp('aa:bb:cc:00:00:04', '192.168.1.31', 'aa:bb:cc:00:00:04', null);
    const colonMac = Object.values(router.uci.dhcp ?? {}).find((s) => s['.type'] === 'host' && s.mac === 'AA:BB:CC:00:00:04');
    assert.equal(colonMac!.name, undefined);

    await reserveIp('aa:bb:cc:00:00:05', '192.168.1.32', 'aa-bb-cc-00-00-05', null);
    const dashMac = Object.values(router.uci.dhcp ?? {}).find((s) => s['.type'] === 'host' && s.mac === 'AA:BB:CC:00:00:05');
    assert.equal(dashMac!.name, undefined);

    // Passing existingId=null for an already-reserved MAC updates in place instead of creating duplicate sections
    await reserveIp('aa:bb:cc:00:00:02', '192.168.1.25', '', null);
    const matchingHosts = Object.values(router.uci.dhcp ?? {}).filter((s) => s['.type'] === 'host' && s.mac === 'AA:BB:CC:00:00:02');
    assert.equal(matchingHosts.length, 1);
    assert.equal(matchingHosts[0].ip, '192.168.1.25');
    assert.equal(matchingHosts[0].name, 'Kid-Phone');

    await renameDevice('AA:BB:CC:00:00:01', 'Home NAS!', 'host_nas');
    assert.equal(router.uci.dhcp.host_nas.name, 'Home-NAS');

    // HW-20: Delete static IP keeps a named entry (only the address goes)...
    await removeReservation('host_offline');
    assert.deepEqual(
      { ...router.uci.dhcp.host_offline },
      { '.type': 'host', mac: 'AA:BB:CC:00:00:99', name: 'OfflineBox' },
      'name kept, ip removed'
    );
    // ...takes `dns` with the address, and deletes an entry that holds nothing but its MAC.
    router.uci.dhcp.h_dns = { '.type': 'host', mac: 'AA:BB:CC:00:00:98', ip: '192.168.1.98', dns: '1', name: 'Printer', leasetime: '1h' };
    await removeReservation('h_dns');
    assert.deepEqual({ ...router.uci.dhcp.h_dns }, { '.type': 'host', mac: 'AA:BB:CC:00:00:98', name: 'Printer', leasetime: '1h' });
    router.uci.dhcp.h_bare = { '.type': 'host', mac: 'AA:BB:CC:00:00:97', ip: '192.168.1.97', dns: '1' };
    await removeReservation('h_bare');
    assert.equal(router.uci.dhcp.h_bare, undefined, 'nothing else held: entry removed');
    // Clearing the name: the option goes; the entry goes once only its MAC is left.
    await renameDevice('AA:BB:CC:00:00:98', '', 'h_dns');
    assert.deepEqual({ ...router.uci.dhcp.h_dns }, { '.type': 'host', mac: 'AA:BB:CC:00:00:98', leasetime: '1h' });
    await renameDevice('AA:BB:CC:00:00:99', '  ', 'host_offline');
    assert.equal(router.uci.dhcp.host_offline, undefined, 'only the MAC was left: entry removed');

    // Block / Unblock
    await setBlocked('AA:BB:CC:00:00:01', 'Home NAS', true, null);
    const blkSec = Object.entries(router.uci.firewall ?? {}).find(([, s]) => s.name === 'Block: Home NAS');
    assert.ok(blkSec);
    await setBlocked('AA:BB:CC:00:00:01', 'Home NAS', false, blkSec![0]);
    assert.equal(router.uci.firewall[blkSec![0]], undefined);

    // Wake validation + etherwake -> ether-wake fallback + non-zero exit handling
    await assert.rejects(() => wake('not-a-mac'), /Invalid MAC/);
    await wake('aa:bb:cc:00:00:01');
    assert.equal(execLog[0].command, '/usr/bin/etherwake');
    assert.equal(execLog[1].command, '/usr/bin/ether-wake');

    router.execHandlers.unshift({
      match: (cmd) => cmd === '/usr/bin/ether-wake',
      reply: () => ({ code: 1, stderr: 'interface down' })
    });
    await assert.rejects(() => wake('AA:BB:CC:00:00:01'), /interface down/);

    // Wi-Fi Kick
    await assert.rejects(() => kickClient('phy0-ap0', 'bad-mac'), /Invalid MAC/);
    await kickClient('phy0-ap0', 'aa:bb:cc:00:00:02');
    assert.ok(router.calls.some((c) => c.object === 'hostapd.phy0-ap0' && c.method === 'del_client' && c.params.addr === 'AA:BB:CC:00:00:02'));

    // Multi-badge consistency
    assert.deepEqual(
      getDeviceStatusBadges({
        blocked: true,
        parental: { mode: 'paused', paused: true, scheduled: true, from: '21:00', to: '07:00' },
        bandwidth: { enabled: true, downMbps: 15, upMbps: null }
      }).map((b) => b.text),
      ['Blocked', 'Internet paused', 'Parental · 21:00–07:00', 'Limit · ↓15/↑∞ Mbps']
    );
  } finally {
    router.restore();
  }
});

test('firewall.ts manages fw4 zones, forwarding, offloading defaults, DMZ, port forwards, and custom rules safely', async () => {
  const router = createMockRouter({
    uci: {
      firewall: {
        '@defaults[0]': { '.type': 'defaults', synflood_protect: '1', drop_invalid: '0', flow_offloading: '1', flow_offloading_hw: '1' },
        lan: { '.type': 'zone', name: 'lan', input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT', network: ['lan'] },
        wan: { '.type': 'zone', name: 'wan', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1', network: ['wan'] },
        fwd0: { '.type': 'forwarding', src: 'lan', dest: 'wan' },
        blk_1: { '.type': 'rule', name: 'Block: Laptop', src: 'lan', dest: 'wan', src_mac: '11:22:33:44:55:66', target: 'REJECT' },
        par_1: { '.type': 'rule', name: 'Parental: Tablet', src: 'lan', dest: 'wan', src_mac: '11:22:33:44:55:77', target: 'REJECT', start_time: '21:00', stop_time: '07:00' },
        custom_1: { '.type': 'rule', name: 'Allow SSH', src: 'wan', dest: 'lan', proto: 'tcp', dest_port: '22', target: 'ACCEPT', enabled: '1' },
        pf_1: { '.type': 'redirect', name: 'HTTPS', src: 'wan', dest: 'lan', target: 'DNAT', proto: ['tcp', 'udp'], src_dport: '443', dest_ip: '192.168.1.50', dest_port: '8443', src_ip: '1.2.3.4', reflection: '1' }
      }
    }
  });

  try {
    const fw = await loadFirewall();
    assert.equal(fw.defaults?.hwOffload, true);
    assert.equal(fw.zones.length, 2);
    assert.equal(fw.forwards.length, 1);

    // Turning off flowOffload clears hwOffload in UCI too
    await saveDefaults({ ...fw.defaults!, flowOffload: false, hwOffload: true, dropInvalid: true });
    assert.equal(router.uci.firewall['@defaults[0]'].flow_offloading, '0');
    assert.equal(router.uci.firewall['@defaults[0]'].flow_offloading_hw, '0');
    assert.equal(router.uci.firewall['@defaults[0]'].drop_invalid, '1');

    // Zone & forwarding changes always request rollback: true
    await saveZone({ ...fw.zones[1], input: 'DROP' });
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'apply' && c.params.rollback === true));

    await addForwarding('wan', 'lan');
    assert.equal((await loadFirewall()).forwards.length, 2);
    await deleteForwarding('fwd0');
    assert.equal((await loadFirewall()).forwards.length, 1);

    // DMZ lifecycle + no-op clear
    assert.equal((await loadDmz()).enabled, false);
    await clearDmz();
    await setDmz('192.168.1.50');
    assert.equal((await loadDmz()).host, '192.168.1.50');
    await setDmz('192.168.1.60');
    assert.equal((await loadDmz()).host, '192.168.1.60');
    await clearDmz();
    assert.equal((await loadDmz()).enabled, false);

    // Port forwards filter out DMZ and delete src_ip when cleared
    const pfs = await loadPortForwards();
    assert.equal(pfs.length, 1);
    assert.equal(pfs[0].proto, 'tcp udp');
    await savePortForward({ ...pfs[0], srcIp: '', reflection: false });
    assert.equal(router.uci.firewall.pf_1.src_ip, undefined);
    assert.equal(router.uci.firewall.pf_1.reflection, '0');

    await addPortForward({ name: 'WireGuard', proto: 'udp', port: '51820', destPort: '', destIp: '192.168.1.2', srcIp: '', reflection: true });
    assert.equal((await loadPortForwards()).length, 2);
    await deletePortForward('pf_1');
    assert.equal((await loadPortForwards()).length, 1);

    // Traffic rules skip Block:/Parental: owned rules and clear optional options
    const rules = await loadRules();
    assert.equal(rules.length, 1);
    await saveRule({ ...rules[0], proto: 'all', destPort: '', srcMac: '', srcIp: '', srcPort: '' });
    assert.equal(router.uci.firewall.custom_1.proto, 'all', 'without a protocol fw4 takes only TCP and UDP (HW-123)');
    assert.equal(router.uci.firewall.custom_1.dest_port, undefined);

    await addRule({ name: 'Drop Telnet', src: 'lan', dest: 'wan', proto: 'tcp', destPort: '23', target: 'DROP', enabled: true, srcMac: 'aa:bb:cc:dd:ee:ff', srcIp: '', srcPort: '' });
    assert.ok(router.calls.filter((c) => c.object === 'uci' && c.method === 'apply' && c.params.rollback === true).length >= 3);
    const allRules = await loadRules();
    assert.equal(allRules.length, 2);
    await reorderRules(allRules.map((r) => r.id).reverse());
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'order'));
    await deleteRule('custom_1');
    assert.equal((await loadRules()).length, 1);

    // Lockout risk detection on DROP/REJECT rules
    assert.equal(assessFirewallRuleRisk({ name: 'Block HTTP input', src: 'lan', dest: '', proto: 'tcp', destPort: '80', target: 'DROP', enabled: true, srcMac: '', srcIp: '', srcPort: '' }).length, 1);
    assert.equal(assessFirewallRuleRisk({ name: 'Block all LAN', src: 'lan', dest: 'wan', proto: 'all', destPort: '', target: 'REJECT', enabled: true, srcMac: '', srcIp: '', srcPort: '' }).length, 1);
    assert.equal(assessFirewallRuleRisk({ name: 'Disabled rule', src: 'lan', dest: '', proto: 'all', destPort: '', target: 'DROP', enabled: false, srcMac: '', srcIp: '', srcPort: '' }).length, 0);
    assert.equal(assessFirewallRuleRisk({ name: 'Block telnet port only', src: 'lan', dest: 'wan', proto: 'tcp', destPort: '23', target: 'DROP', enabled: true, srcMac: '', srcIp: '', srcPort: '' }).length, 0);
  } finally {
    router.restore();
  }

  // Dynamic WAN firewall zone resolution for non-'wan' uplinks (e.g. 'isp' in zone 'isp_edge')
  const customZoneRouter = createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1' },
        isp: { '.type': 'interface', proto: 'pppoe', device: 'eth1' }
      },
      firewall: {
        lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
        isp_edge: { '.type': 'zone', name: 'isp_edge', masq: '1', network: ['isp'] }
      }
    },
    handlers: {
      'network.interface.dump': () => ({
        interface: [{ interface: 'isp', up: true, proto: 'pppoe', route: [{ target: '0.0.0.0', mask: 0 }] }]
      })
    }
  });
  try {
    assert.equal(await resolveWanZoneName(), 'isp_edge');
    await addPortForward({ name: 'Web', proto: 'tcp', port: '443', destPort: '443', destIp: '192.168.1.50', srcIp: '', reflection: true });
    const addedPf = Object.values(customZoneRouter.uci.firewall ?? {}).find((s) => s['.type'] === 'redirect');
    assert.equal(addedPf!.src, 'isp_edge');
    await setDmz('192.168.1.60');
    assert.equal(customZoneRouter.uci.firewall.dmz.src, 'isp_edge');
    assert.equal(await stageWanZone('vpnc_work', true), true);
    assert.ok(customZoneRouter.uci.firewall.isp_edge.network!.includes('vpnc_work'));

    const fwSrc = readSource('src/screens/Firewall.svelte');
    assert.ok(fwSrc.includes('assessFirewallRuleRisk'));
    assert.ok(fwSrc.includes('ruleConfirmOpen'));
    assert.ok(fwSrc.includes('startRollbackConfirm(`Firewall rule'));
  } finally {
    customZoneRouter.restore();
  }
});

test('protection.ts detects missing vs installed adblock/banip/adguardhome and writes lists safely', async () => {
  const rEmpty = createMockRouter();
  try {
    const empty = await loadProtection();
    assert.equal(empty.every((f) => !f.installed), true);
  } finally {
    rEmpty.restore();
  }

  const router = createMockRouter({
    stats: { '/usr/bin/adblock.sh': { type: 'file' }, '/usr/bin/banip-service.sh': { type: 'file' }, '/usr/bin/AdGuardHome': { type: 'file' } }, // HW-40: packages installed
    uci: {
      adblock: { global: { '.type': 'adblock', adb_enabled: '1' } },
      banip: { global: { '.type': 'banip', ban_enabled: '0' } }
    },
    files: {
      '/etc/adblock/adblock.allowlist': 'good.example.com\n',
      '/etc/adblock/adblock.blacklist': 'ads.example.com\n'
    }
  });
  try {
    const list = await loadProtection();
    assert.equal(list.find((f) => f.id === 'adblock')?.enabled, true);
    assert.equal(list.find((f) => f.id === 'banip')?.enabled, false);
    assert.equal(list.find((f) => f.id === 'adguardhome')?.installed, false);

    await setFeature(list.find((f) => f.id === 'banip')!, true);
    assert.equal(router.uci.banip.global.ban_enabled, '1');
    await refreshProtection('adblock');

    const lists = await loadAdblockLists();
    assert.equal(lists.allow, 'good.example.com\n');
    await saveAdblockLists('new-allow.com\n', 'new-block.com\n');
    assert.equal(router.files['/etc/adblock/adblock.allowlist'], 'new-allow.com\n');
    assert.ok(router.calls.some((c) => c.object === 'rc' && c.method === 'init' && c.params.name === 'adblock'));
  } finally {
    router.restore();
  }
});

test('vpn.ts & tailscale.ts cover WireGuard server/client, OpenVPN, PBR, and Tailscale auth/error paths', async () => {
  const writtenFiles: Record<string, string> = {};
  const router = createMockRouter({
    // HW-33: WireGuard support (wireguard-tools' netifd handler) is checked before any write.
    // pbr + tailscale installed (U-PKG: installed needs the package's own file).
    stats: { '/lib/netifd/proto/wireguard.sh': { type: 'file' }, '/etc/init.d/pbr': { type: 'file' }, '/usr/sbin/tailscale': { type: 'file' } },
    uci: {
      network: {},
      firewall: {
        lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
        wan: { '.type': 'zone', name: 'wan', network: ['wan'] }
      },
      openvpn: {
        office: { '.type': 'openvpn', name: 'Office', client: '1', enabled: '1' }
      },
      pbr: {}
    },
    handlers: {
      'file.write': (p) => { writtenFiles[String(p.path)] = String(p.data ?? ''); return {}; },
      'file.exec': (p) => {
        if (String(p.command).includes('wg')) {
          const args = Array.isArray(p.params) ? p.params.map(String) : [];
          if (args.includes('dump')) throw new Error('must never call wg show all dump');
          if (args.includes('public-key')) return { code: 0, stdout: 'wg0\tSERVERPUBKEY\n' };
          if (args.includes('latest-handshakes')) return { code: 0, stdout: 'wg0\txTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=\t1700000000\n' };
          if (args.includes('transfer')) return { code: 0, stdout: 'wg0\txTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=\t1024\t2048\n' };
        }
        return { code: 0, stdout: '' };
      }
    }
  });

  try {
    const srv = await createWgServer('10.66.66.1/24', '51820');
    assert.ok(srv.publicKey);
    assert.ok(router.uci.firewall.lan.network!.includes('wg0'));

    await addPeer('wg0', 'Phone', 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=', '10.66.66.2/32');
    assert.ok(router.calls.some((c) => c.object === 'network.interface.wg0' && c.method === 'down'));
    assert.ok(router.calls.some((c) => c.object === 'network.interface.wg0' && c.method === 'up'));
    const st1 = await loadVpn();
    assert.equal(st1.wg[0].publicKey, 'SERVERPUBKEY');
    assert.equal(st1.wg[0].peers[0].rxBytes, 1024);
    assert.equal(st1.pbrInstalled, true);

    const cfg = generatePeerConfig({
      clientPrivateKey: 'CLIPRIV', clientIp: '10.66.66.2/32',
      serverPublicKey: 'SERVERPUBKEY', endpointHost: 'home.example.com', listenPort: '51820'
    });
    assert.match(cfg, /Endpoint = home\.example\.com:51820/);

    const beforeToggleCalls = router.calls.length;
    await setWgEnabled('wg0', false);
    assert.equal(router.uci.network.wg0.disabled, '1');
    assert.ok(router.calls.slice(beforeToggleCalls).some((c) => c.object === 'network.interface.wg0' && c.method === 'down'));

    const beforeDelCalls = router.calls.length;
    await deletePeer(st1.wg[0].peers[0].id);
    assert.ok(router.calls.slice(beforeDelCalls).some((c) => c.object === 'network.interface.wg0' && c.method === 'up'));

    // Invalid WireGuard config must reject cleanly
    await assert.rejects(() => addWgClient('Broken', '[Interface]\n'), /Missing WireGuard private key/i);
    await addWgClient('VeryLongProviderNameHere', '[Interface]\nPrivateKey = xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=\nEndpoint = [2001:db8::1]:51820\nAllowedIPs = 0.0.0.0/0, ::/0');
    const clientWg = (await loadVpn()).wg.find((w) => w.role === 'client')!;
    assert.ok(clientWg.id.length <= 15);
    assert.ok(router.uci.firewall.wan.network!.includes(clientWg.id));

    await deleteWgClient(clientWg.id);
    assert.equal(router.uci.network[clientWg.id], undefined);
    assert.equal(router.uci.firewall.wan.network!.includes(clientWg.id), false);

    // OpenVPN & PBR
    await addOvpnClient('Home VPN', 'client\ndev tun\n');
    assert.equal(writtenFiles['/etc/openvpn/home_vpn.ovpn'], 'client\ndev tun\n');
    await setOvpnEnabled('office', false);
    assert.equal(router.uci.openvpn.office.enabled, '0');
    await deleteOvpn('office');
    assert.equal(router.uci.openvpn.office, undefined);

    await addPbrPolicy('AppleTV', '192.168.1.101', 'wan');
    const pbrId = (await loadVpn()).pbrPolicies[0].id;
    await deletePbrPolicy(pbrId);
    assert.equal((await loadVpn()).pbrPolicies.length, 0);

    // Tailscale status, login URL extraction, and error codes
    router.handlers['file.exec'] = () => ubusError(6); // ACL denied
    assert.match((await loadTailscale()).reason, /access rules \(rpcd ACL\)/);

    router.handlers['file.exec'] = () => ubusError(4); // Not installed
    assert.match((await loadTailscale()).reason, /not found/);

    router.handlers['file.exec'] = () => ({
      code: 0,
      stdout: JSON.stringify({
        BackendState: 'NeedsLogin',
        AuthURL: 'https://login.tailscale.com/a/abc123',
        Self: { HostName: 'openwrt', TailscaleIPs: ['fd7a::1', '100.64.0.5'], OS: 'linux', Online: false },
        Peer: { p1: { DNSName: 'laptop.tailnet.ts.net.', TailscaleIPs: ['100.64.0.9'], OS: 'macOS', Online: true } },
        CurrentTailnet: { Name: 'home.ts.net' }
      })
    });
    const ts = await loadTailscale();
    assert.equal(ts.installed, true);
    assert.equal(ts.state, 'needslogin');
    assert.equal(ts.selfIp, '100.64.0.5');
    assert.equal(ts.peers.length, 2);

    router.handlers['file.exec'] = () => ({ code: 1, stdout: '', stderr: 'To authenticate, visit: https://login.tailscale.com/a/xyz' });
    assert.equal((await tailscaleUp()).authUrl, 'https://login.tailscale.com/a/xyz');

    router.handlers['file.exec'] = () => ({ code: 1, stdout: '', stderr: 'daemon down' });
    await assert.rejects(() => tailscaleDown(), /daemon down/);
  } finally {
    router.restore();
  }
});

test('Overview status aggregation: loadBlockedByMac, countDeviceControlFlags, NetworkMap contracts & mock demo parity', async () => {
  const router = createMockRouter({
    uci: {
      firewall: {
        blk_active: { '.type': 'rule', name: 'Block: Console', src: 'lan', dest: 'wan', src_mac: 'aa:bb:cc:11:22:01', target: 'REJECT', enabled: '1' },
        blk_disabled: { '.type': 'rule', name: 'Block: Old Phone', src: 'lan', dest: 'wan', src_mac: 'aa:bb:cc:11:22:02', target: 'REJECT', enabled: '0' },
        blk_nomac: { '.type': 'rule', name: 'Block: Broken', src: 'lan', dest: 'wan', target: 'REJECT', enabled: '1' },
        par_pause: { '.type': 'rule', name: 'Parental Pause: Tablet', src: 'lan', dest: 'wan', src_mac: 'aa:bb:cc:11:22:01', target: 'REJECT', enabled: '1' },
        par_sched: { '.type': 'rule', name: 'Parental: Tablet', src: 'lan', dest: 'wan', src_mac: 'aa:bb:cc:11:22:01', start_time: '21:00', stop_time: '07:00', weekdays: 'Mon Tue', target: 'REJECT', enabled: '1' },
        par_sched_other: { '.type': 'rule', name: 'Parental: Kid', src: 'lan', dest: 'wan', src_mac: 'aa:bb:cc:11:22:03', start_time: '20:00', stop_time: '06:00', target: 'REJECT', enabled: '1' },
        zone_lan: { '.type': 'zone', name: 'lan' }
      },
      flux: {
        bw_1: { '.type': 'bw_limit', mac: 'aa:bb:cc:11:22:01', ip: '192.168.1.50', name: 'Console', enabled: '1', down_mbps: '20', up_mbps: '5' },
        bw_off: { '.type': 'bw_limit', mac: 'aa:bb:cc:11:22:04', ip: '192.168.1.51', name: 'Laptop', enabled: '0', down_mbps: '10', up_mbps: '5' },
        bw_empty: { '.type': 'bw_limit', mac: 'aa:bb:cc:11:22:05', ip: '192.168.1.52', name: 'TV', enabled: '1' }
      }
    }
  });

  try {
    const [blockedByMac, parentalByMac, bwState] = await Promise.all([
      loadBlockedByMac(),
      loadParental(),
      loadBandwidthState()
    ]);

    assert.deepEqual(blockedByMac, { 'AA:BB:CC:11:22:01': true });
    assert.deepEqual(
      countDeviceControlFlags({ blockedByMac, parentalByMac, bwByMac: bwState.limits }),
      { blocked: 1, paused: 1, scheduled: 2, limited: 1, restrictedDevices: 2 }
    );

    // Offline / off states contribute zero counts
    assert.deepEqual(
      countDeviceControlFlags({
        blockedByMac: { 'AA:BB:CC:11:22:09': false },
        parentalByMac: { 'AA:BB:CC:11:22:09': { mode: 'off', paused: false, scheduled: false } },
        bwByMac: { 'AA:BB:CC:11:22:09': { enabled: true, downMbps: null, upMbps: null } }
      }),
      { blocked: 0, paused: 0, scheduled: 0, limited: 0, restrictedDevices: 0 }
    );

    // ACL / Ubus error bubbles when loadBlockedByMac cannot read firewall UCI
    router.handlers['uci.get'] = () => ubusError(6);
    await assert.rejects(() => loadBlockedByMac());
  } finally {
    router.restore();
  }

  // Mock UI demo parity: verify seeded firewall/flux rules surface all 4 badge categories
  const mockFw = (mockCall('uci', 'get', { config: 'firewall' }) as UciGetReply).values;
  const mockFlux = (mockCall('uci', 'get', { config: 'flux' }) as UciGetReply).values;
  const mockRuleNames = Object.values(mockFw).map((s) => String(s?.name ?? ''));
  assert.ok(mockRuleNames.some((n) => n.startsWith('Parental:')));
  assert.ok(mockRuleNames.some((n) => n.startsWith('Parental Pause:')));
  assert.ok(mockRuleNames.some((n) => n.startsWith('Block:')));
  assert.ok(Object.values(mockFlux).some((s) => s?.['.type'] === 'bw_limit' && s?.enabled === '1'));

  // Overview screen contract checks
  const mapSrc = readSource('src/screens/NetworkMap.svelte');
  assert.match(mapSrc, /<h2>\s*Connected Devices/);
  assert.ok(mapSrc.includes('class="cnt-pill"'));
  assert.ok(!mapSrc.includes('Connected Clients'));
  assert.ok(mapSrc.includes('getDeviceStatusBadges'));
  assert.ok(mapSrc.includes('$deviceConfigTick'));
  assert.ok(mapSrc.includes('<Facts divided'));
});
