import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { WG_PROTO_HANDLER, addWgClient, createWgServer, deleteWgServer, loadVpn, restartNetworkService } from '../src/lib/vpn';
import { wgIfaceState } from '../src/lib/vpnView';

const WG = { [WG_PROTO_HANDLER]: { type: 'file' } };
const QUICK = '[Interface]\nPrivateKey = K1\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = P1\nEndpoint = 192.168.1.2:51821\nAllowedIPs = 10.0.0.1/32';

// Regression (HW-33, HIL 2026-12-23): without wireguard-tools, Create WireGuard server wrote wg0, put it
// in the LAN zone and opened udp/51820 on the WAN, and the page showed "Active" while netifd said
// proto none / NO_DEVICE.
test('HW-33: no WireGuard support → create server/client refuse before any write; loadVpn says so', async () => {
  const router = createMockRouter({ uci: { network: {}, firewall: { lan: { '.type': 'zone', name: 'lan', network: ['lan'] } } } });
  try {
    await assert.rejects(() => createWgServer('10.66.66.1/24', '51820'), /WireGuard is not installed/);
    await assert.rejects(() => addWgClient('Office', QUICK), /WireGuard is not installed/);
    assert.ok(!router.calls.some((c) => c.object === 'uci' && ['add', 'set', 'delete', 'apply', 'commit'].includes(c.method)), 'nothing staged');
    assert.equal((await loadVpn()).wgSupported, false);
  } finally {
    router.restore();
  }
});

test('HW-33: live state from netifd; the chip never says Active for a tunnel that is down', async () => {
  const router = createMockRouter({
    stats: WG,
    uci: { network: { wg0: { '.type': 'interface', proto: 'wireguard', listen_port: '51820', addresses: ['10.66.66.1/24'] } } },
    handlers: {
      'network.interface.dump': () => ({ interface: [{ interface: 'wg0', up: false, proto: 'none', errors: [{ subsystem: 'interface', code: 'NO_DEVICE' }] }] })
    }
  });
  try {
    const st = await loadVpn();
    assert.equal(st.wgSupported, true);
    assert.equal(st.wg[0]!.up, false);
    assert.equal(st.wg[0]!.errorCode, 'NO_DEVICE');
  } finally {
    router.restore();
  }
  assert.deepEqual(wgIfaceState({ disabled: false, up: true }, 'ready'), { cls: 'st-ok', label: 'Active', reason: '' });
  assert.equal(wgIfaceState({ disabled: true, up: false }, 'ready').label, 'Disabled');
  const down = wgIfaceState({ disabled: false, up: false, errorCode: 'NO_DEVICE' }, 'missing');
  assert.equal(down.label, 'Not running');
  assert.match(down.reason, /WireGuard is not installed/);
  assert.match(wgIfaceState({ disabled: false, up: false, errorCode: 'SETUP_FAILED' }, 'ready').reason, /SETUP_FAILED/);
  assert.equal(wgIfaceState({ disabled: false }, 'ready').label, 'Status unknown');
});

test('HW-33: Remove server deletes the interface, its devices, its zone entry and its own rule only', async () => {
  const router = createMockRouter({
    stats: WG,
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static' },
        wg0: { '.type': 'interface', proto: 'wireguard', listen_port: '51820', addresses: ['10.66.66.1/24'] },
        p1: { '.type': 'wireguard_wg0', public_key: 'X', allowed_ips: ['10.66.66.2/32'] },
        other: { '.type': 'wireguard_wg9', public_key: 'Y' }
      },
      firewall: {
        lan: { '.type': 'zone', name: 'lan', network: ['lan', 'wg0'] },
        wan: { '.type': 'zone', name: 'wan', network: ['wan'] },
        r1: { '.type': 'rule', name: 'Allow-WireGuard-wg0', src: 'wan', proto: 'udp', dest_port: '51820', target: 'ACCEPT' },
        r2: { '.type': 'rule', name: 'Allow-Ping', src: 'wan', proto: 'icmp', target: 'ACCEPT' }
      }
    }
  });
  try {
    await deleteWgServer('wg0');
    assert.equal(router.uci.network.wg0, undefined);
    assert.equal(router.uci.network.p1, undefined);
    assert.ok(router.uci.network.other, 'another interface\'s peer stays');
    assert.deepEqual(router.uci.firewall.lan.network, ['lan']);
    assert.equal(router.uci.firewall.r1, undefined);
    assert.ok(router.uci.firewall.r2, 'other rules stay');
    assert.ok(router.calls.some((c) => c.object === 'uci' && (c.method === 'apply' || c.method === 'confirm')), 'applied (with rollback)');
    await assert.rejects(() => deleteWgServer('lan'), /not a WireGuard interface/);
    await assert.rejects(() => deleteWgServer('bad name;'), /Invalid WireGuard interface name/);
  } finally {
    router.restore();
  }
});

test('HW-33: the screen wiring (not-installed card, Remove with confirm + management-path guard)', () => {
  const comp = readFileSync('src/components/vpn/VpnServerWg.svelte', 'utf8');
  assert.match(comp, /\{#if !serverWg\.length && wgSupport === 'missing'\}\s*<NotInstalled/);
  assert.match(comp, /wgIfaceState\(w, wgSupport\)/);
  assert.match(comp, /class="btn danger" onclick=\{\(\) => onRemoveServer\(w\)\}/);
  const scr = readFileSync('src/screens/Vpn.svelte', 'utf8');
  assert.match(scr, /carriesManagementPath\(\{ ipv4, ipv6 \}, location\.hostname\) === 'yes'/);
  assert.match(scr, /open=\{!!removeServer\}[\s\S]*danger=\{true\}/);
  const cl = readFileSync('src/components/vpn/VpnClients.svelte', 'utf8');
  assert.match(cl, /disabled=\{busy \|\| \(cType === 'wg' && wgSupport !== 'ready'\)\}/);
});

// Regression (HW-34, HIL 2026-12-23, VERIFIED 25.12.7): right after `apk add wireguard-tools` netifd has
// not loaded the handler (get_proto_handlers has no wireguard), so a new tunnel stays proto none /
// NO_DEVICE until `network restart`. Flux says so and offers that one restart.
test('HW-34: installed but not loaded → needs-restart; create refuses; the restart waits for the handler', async () => {
  let loaded = false;
  const router = createMockRouter({
    stats: WG,
    uci: { network: {}, firewall: {} },
    handlers: {
      'network.get_proto_handlers': () => ({ static: {}, ...(loaded ? { wireguard: {} } : {}) }),
      'network.restart': () => { loaded = true; return {}; }
    }
  });
  try {
    const st = await loadVpn();
    assert.equal(st.wgSupport, 'needs-restart');
    assert.equal(st.wgSupported, false);
    await assert.rejects(() => createWgServer('10.66.66.1/24', '51820'), /network service has to restart once/);
    await assert.rejects(() => addWgClient('Office', QUICK), /network service has to restart once/);
    assert.ok(!router.calls.some((c) => c.object === 'uci' && ['add', 'set'].includes(c.method)), 'nothing staged');
    assert.equal(await restartNetworkService(undefined, { budgetMs: 200, stepMs: 10 }), true);
    assert.ok(router.calls.some((c) => c.object === 'network' && c.method === 'restart'));
    assert.equal((await loadVpn()).wgSupport, 'ready');
  } finally {
    router.restore();
  }
  const notice = readFileSync('src/components/vpn/WgRestartNotice.svelte', 'utf8');
  assert.match(notice, /class="btn sm"/);
  assert.match(notice, /Every connection drops for about 20 seconds/);
  assert.equal((readFileSync('src/screens/Vpn.svelte', 'utf8').match(/\{#if vpn\.wgSupport === 'needs-restart'\}<WgRestartNotice/g) ?? []).length, 2, 'server (WireGuard) and client');
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as Record<string, { read?: { ubus?: Record<string, string[]> }; write?: { ubus?: Record<string, string[]> } }>;
  assert.ok(acl.flux?.read?.ubus?.network?.includes('get_proto_handlers'), 'ACL: read');
  assert.ok(acl.flux?.write?.ubus?.network?.includes('restart'), 'ACL: restart');
});

// HW-143 (R1, 2026-12-30): after a network restart netifd had no `dhcp`: the uplink was "up" without an address.
test('HW-143: a connection type that is missing after the restart gets one more restart, then a plain message', async () => {
  const run = async (gapsAfter: number, late = 0) => {
    let restarts = 0;
    let asked = 0;
    const router = createMockRouter({
      stats: WG,
      uci: { network: {}, firewall: {} },
      handlers: {
        'network.get_proto_handlers': () => {
          if (!restarts) return { static: {}, dhcp: {}, pppoe: {} };
          const gap = restarts <= gapsAfter || asked++ < late;
          return { static: {}, wireguard: {}, pppoe: {}, ...(gap ? {} : { dhcp: {} }) };
        },
        'network.restart': () => {
          restarts++;
          return {};
        }
      }
    });
    try {
      const result = await restartNetworkService(undefined, { budgetMs: 200, stepMs: 5 }).catch((e: Error) => e.message);
      return { result, restarts };
    } finally {
      router.restore();
    }
  };
  assert.deepEqual(await run(0), { result: true, restarts: 1 }, 'nothing missing: one restart');
  assert.deepEqual(await run(0, 2), { result: true, restarts: 1 }, 'still loading: no second restart');
  assert.deepEqual(await run(1), { result: true, restarts: 2 }, 'dhcp missing: one more restart');
  const never = await run(9);
  assert.equal(never.restarts, 2, 'never in a circle');
  assert.match(String(never.result), /came back without dhcp/);
});
