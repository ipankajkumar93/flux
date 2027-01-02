import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRules, reorderRules } from '../src/lib/firewall';
import { parseWgQuick, addWgClient, addOvpnClient, createWgServer, uniqueSlug } from '../src/lib/vpn';
import { saveBandwidthLimit, BANDWIDTH_NFT_PATH } from '../src/lib/bandwidth';
import { loadReservations, reserveIp, wake } from '../src/lib/devices';
import { loadAdblockLists, saveAdblockLists, refreshProtection } from '../src/lib/protection';
import { saveQos } from '../src/lib/qos';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { readFileSync } from 'node:fs';
import { readSource } from './helpers/source';

// C-64: `uci order` positions every listed section, so the whole section order must be sent.
test('reorderRules sends the full firewall order and keeps Block/Parental rules in place', async () => {
  const router = createMockRouter({
    uci: {
      firewall: {
        d: { '.type': 'defaults' },
        z: { '.type': 'zone', name: 'lan' },
        a: { '.type': 'rule', name: 'A' },
        blk: { '.type': 'rule', name: 'Block: Phone' },
        b: { '.type': 'rule', name: 'B' },
        pp: { '.type': 'rule', name: 'Parental Pause: Kid' },
        c: { '.type': 'rule', name: 'C' }
      }
    }
  });
  try {
    assert.deepEqual(
      (await loadRules()).map((r) => r.id),
      ['a', 'b', 'c'],
      'Parental Pause is not a traffic rule'
    );
    await reorderRules(['b', 'a', 'c']);
    const order = router.calls.find((c) => c.object === 'uci' && c.method === 'order')!;
    assert.deepEqual(order.params.sections, ['d', 'z', 'b', 'blk', 'a', 'pp', 'c']);
  } finally {
    router.restore();
  }
});

// C-65
test('parseWgQuick reads PresharedKey, DNS and every peer', () => {
  const cfg = parseWgQuick(`[Interface]
PrivateKey = PRIV
Address = 10.0.0.2/32, fd00::2/128
DNS = 10.0.0.1, 1.1.1.1
[Peer]
PublicKey = PUB1
PresharedKey = PSK1
Endpoint = vpn.example.com:51820
AllowedIPs = 0.0.0.0/0
[Peer]
PublicKey = PUB2
AllowedIPs = 10.9.0.0/24`);
  assert.deepEqual(cfg.addresses, ['10.0.0.2/32', 'fd00::2/128']);
  assert.deepEqual(cfg.dns, ['10.0.0.1', '1.1.1.1']);
  assert.equal(cfg.peers.length, 2);
  assert.equal(cfg.peers[0]!.presharedKey, 'PSK1');
});

test('addWgClient keeps PSK/DNS/extra peers and does not overwrite an existing interface', async () => {
  const router = createMockRouter({
    stats: { '/lib/netifd/proto/wireguard.sh': { type: 'file' } }, // HW-33: WireGuard installed
    uci: { network: { vpnc_home: { '.type': 'interface', proto: 'wireguard' } }, firewall: {} }
  });
  try {
    const k1 = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';
    const k2 = 'u4L7M3Z9R2P1Q8W5V0X6Y2C4B7N9M1K3J5H7G9F2D4A=';
    await addWgClient(
      'Home',
      `[Interface]\nPrivateKey = ${k1}\nAddress = 10.0.0.2/32\nDNS = 10.0.0.1\n[Peer]\nPublicKey = ${k1}\nPresharedKey = ${k2}\nEndpoint = h.example:1234\nAllowedIPs = 0.0.0.0/0\n[Peer]\nPublicKey = ${k2}\nAllowedIPs = 10.1.0.0/16\n`
    );
    assert.equal(router.uci.network.vpnc_home.proto, 'wireguard');
    const created = router.uci.network.vpnc_home_2;
    assert.deepEqual(created.dns, ['10.0.0.1']);
    const peers = Object.values(router.uci.network).filter((s) => s['.type'] === 'wireguard_vpnc_home_2');
    assert.equal(peers.length, 2);
    assert.equal(peers[0].preshared_key, k2);
  } finally {
    router.restore();
  }
});

test('addOvpnClient never overwrites an existing profile or section', async () => {
  const router = createMockRouter({
    uci: { openvpn: { work: { '.type': 'openvpn', config: '/etc/openvpn/work.ovpn' } } }
  });
  try {
    await addOvpnClient('Work', 'client\n');
    assert.ok(router.uci.openvpn.work_2, 'a second section was created');
    assert.equal(router.uci.openvpn.work.config, '/etc/openvpn/work.ovpn');
    assert.equal(router.uci.openvpn.work_2.config, '/etc/openvpn/work_2.ovpn');
  } finally {
    router.restore();
  }
  assert.equal(uniqueSlug('a', new Set(['a', 'a_2'])), 'a_3');
});

test('createWgServer uses the real LAN and WAN zones', async () => {
  const router = createMockRouter({
    stats: { '/lib/netifd/proto/wireguard.sh': { type: 'file' } }, // HW-33: WireGuard installed
    uci: {
      network: { wan: { '.type': 'interface', proto: 'dhcp' }, lan: { '.type': 'interface' } },
      firewall: {
        zl: { '.type': 'zone', name: 'home', network: ['lan'] },
        zw: { '.type': 'zone', name: 'internet', network: ['wan'], masq: '1' }
      }
    }
  });
  try {
    await createWgServer('10.66.66.1/24', '51820');
    assert.deepEqual(router.uci.firewall.zl.network, ['lan', 'wg0']);
    const rule = Object.values(router.uci.firewall).find((s) => s.name === 'Allow-WireGuard-wg0');
    assert.equal(rule!.src, 'internet');
  } finally {
    router.restore();
  }
});

// C-66
test('bandwidth .nft file is written only after the apply succeeds', async () => {
  const files: string[] = [];
  const router = createMockRouter({
    uci: { flux: {}, firewall: {} },
    handlers: {
      'uci.apply': () => ubusError(5),
      'file.write': (p) => {
        files.push(String(p.path));
        return {};
      }
    }
  });
  try {
    await assert.rejects(() =>
      saveBandwidthLimit({
        mac: 'AA:BB:CC:00:00:01',
        ip: '192.168.1.5',
        name: 'x',
        enabled: true,
        downMbps: 5,
        upMbps: null
      })
    );
    assert.equal(files.includes(BANDWIDTH_NFT_PATH), false);
  } finally {
    router.restore();
  }
});

test('download limit is keyed on the static reservation only', async () => {
  const { bwSaveCheck } = await import('../src/lib/deviceDrawer');
  const draft = { enabled: true, down: '10', up: '' };
  const leaseOnly = bwSaveCheck(draft, { mac: 'AA:BB:CC:00:00:01', name: 'TV', reservedIp: null });
  assert.equal(leaseOnly.ok, false, 'a DHCP lease address is never used for a download limit');
  const reserved = bwSaveCheck(draft, { mac: 'AA:BB:CC:00:00:01', name: 'TV', reservedIp: ' 192.168.1.30 ' });
  assert.ok(reserved.ok);
  assert.equal(reserved.limit.ip, '192.168.1.30');
  assert.match(readFileSync('src/lib/deviceDrawer.ts', 'utf8'), /const targetIp = \(row\.reservedIp \|\| ''\)\.trim\(\)/);
});

// C-67
test('multi-MAC dhcp host lists are expanded on read and not flattened by reserveIp', async () => {
  const router = createMockRouter({
    uci: {
      dhcp: {
        h1: { '.type': 'host', mac: ['aa:bb:cc:00:00:01', 'aa:bb:cc:00:00:02'], ip: '192.168.1.9', name: 'laptop' }
      }
    }
  });
  try {
    const res = await loadReservations();
    assert.deepEqual(
      res.map((r) => r.mac),
      ['AA:BB:CC:00:00:01', 'AA:BB:CC:00:00:02']
    );
    await reserveIp('AA:BB:CC:00:00:02', '192.168.1.10', 'laptop', 'h1');
    assert.deepEqual(router.uci.dhcp.h1.mac, ['aa:bb:cc:00:00:01', 'aa:bb:cc:00:00:02']);
    assert.equal(router.uci.dhcp.h1.ip, '192.168.1.10');
  } finally {
    router.restore();
  }
});

test('wake execs the absolute ACL-granted path on the LAN device', async () => {
  const cmds: string[][] = [];
  const router = createMockRouter({
    objects: { 'network.interface.lan': { status: {} } },
    handlers: { 'network.interface.lan.status': () => ({ l3_device: 'br-home' }) },
    execHandlers: [
      {
        match: () => true,
        reply: (c, a) => {
          cmds.push([c, ...a]);
          return { code: 0 };
        }
      }
    ]
  });
  try {
    await wake('aa:bb:cc:00:00:01');
    assert.deepEqual(cmds[0], ['/usr/bin/etherwake', '-i', 'br-home', 'AA:BB:CC:00:00:01']);
  } finally {
    router.restore();
  }
});

test('Devices.svelte forces the reload after a save and ignores stale loads', () => {
  const src = readFileSync('src/screens/Devices.svelte', 'utf8');
  assert.match(src, /async function load\(silent = false, force = false\)/);
  assert.match(src, /if \(seq !== loadSeq\) return;/);
  // A saved static IP (lib/devicesRun.ts reserveDevice) is followed by a forced reload.
  assert.match(src, /if \(await reserveDevice\(r, ctx\(\), markBusy\(r\)\)\) await saved\(\);/);
  assert.match(src, /async function saved\(\) \{\s*notifyOtherScreens\(\);\s*await load\(true, true\);/);
  assert.match(readFileSync('src/lib/devicesRun.ts', 'utf8'), /await deps\.reserveIp\(r\.mac, ip, r\.name, r\.reserveId, client\);/);
});

// C-69
test('adblock uses whichever block-list file exists and a failed reload is reported', async () => {
  const router = createMockRouter({
    files: { '/etc/adblock/adblock.blocklist': 'ads.example\n', '/etc/adblock/adblock.allowlist': '' },
    stats: { '/etc/adblock/adblock.blocklist': { type: 'file' } },
    // adblock reloads through rc init; banIP through file.exec (HW-43). A failure other than banIP's busy exit 1 is reported as such.
    handlers: { 'rc.init': () => ubusError(4), 'file.exec': () => ubusError(6) }
  });
  try {
    assert.equal((await loadAdblockLists()).block, 'ads.example\n');
    await assert.rejects(() => saveAdblockLists('', 'x.example\n'), /did not reload/);
    await assert.rejects(() => refreshProtection('banip'), /did not reload/);
  } finally {
    router.restore();
  }
});

test('saveQos does not force cake on an existing queue and refuses an empty interface', async () => {
  const router = createMockRouter({ uci: { sqm: { q1: { '.type': 'queue', qdisc: 'fq_codel', interface: 'eth0' } } } });
  try {
    const base = {
      id: 'q1',
      interface: 'eth0',
      enabled: true,
      downMbps: 10,
      upMbps: 5,
      script: 'simple.qos',
      linklayer: 'none' as const,
      overhead: ''
    };
    await saveQos(base);
    assert.equal(router.uci.sqm.q1.qdisc, 'fq_codel');
    await assert.rejects(() => saveQos({ ...base, interface: '' }), /WAN interface/);
  } finally {
    router.restore();
  }
});

// C-70
test('screens show the router error detail and validate source CIDR prefixes', () => {
  const pf = readSource('src/screens/PortForwarding.svelte');
  assert.match(pf, /failText\('Could not save port forward', e\)/);
  assert.match(pf, /isCidr4\(srcIp\.trim\(\)\)/);
  assert.match(readFileSync('src/screens/Dmz.svelte', 'utf8'), /failText\('Could not enable DMZ', e\)/);
  assert.match(readSource('src/screens/Firewall.svelte'), /isCidr4\(v\)/);
});
