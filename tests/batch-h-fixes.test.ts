import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { confirmState } from '../src/lib/confirm';
import { DDNS_UPDATER, loadDdns } from '../src/lib/ddns';
import { syncSingleAdoptedBeacon } from '../src/lib/meshSync';
import { configureBeaconTimeAndCountry } from '../src/lib/timeSync';
import { addOvpnClient, addPeer, deleteOvpn, parseWgQuick, setOvpnEnabled, wgClientConfigProblem } from '../src/lib/vpn';
import { clientRows } from '../src/lib/vpnView';
import { loadWan, stageWan } from '../src/lib/wan';
import { createMockRouter } from './helpers/mockRouter';

const VALID_KEY = Buffer.alloc(32, 7).toString('base64');
const VALID_KEY_2 = Buffer.alloc(32, 9).toString('base64');

function resetConfirm() {
  confirmState.set({
    active: false,
    seconds: 0,
    totalSeconds: 60,
    label: '',
    probing: false,
    reachable: true,
    lifecycle: 'idle',
    warnings: []
  });
}

test('VPN-08: wgClientConfigProblem rejects bad keys, addresses, AllowedIPs, and ports naming the field', () => {
  assert.match(
    wgClientConfigProblem(
      parseWgQuick(`[Interface]\nPrivateKey = short\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = ${VALID_KEY_2}\nEndpoint = 192.0.2.1:51820\nAllowedIPs = 0.0.0.0/0`)
    ),
    /private key/i
  );
  assert.match(
    wgClientConfigProblem(
      parseWgQuick(`[Interface]\nPrivateKey = ${VALID_KEY}\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = bad\nEndpoint = 192.0.2.1:51820`)
    ),
    /public key/i
  );
  assert.match(
    wgClientConfigProblem(
      parseWgQuick(`[Interface]\nPrivateKey = ${VALID_KEY}\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = ${VALID_KEY_2}\nPresharedKey = bad\nEndpoint = 192.0.2.1:51820`)
    ),
    /preshared key/i
  );
  assert.match(
    wgClientConfigProblem(
      parseWgQuick(`[Interface]\nPrivateKey = ${VALID_KEY}\nAddress = not-an-ip\n[Peer]\nPublicKey = ${VALID_KEY_2}\nEndpoint = 192.0.2.1:51820`)
    ),
    /Address/i
  );
  assert.match(
    wgClientConfigProblem(
      parseWgQuick(`[Interface]\nPrivateKey = ${VALID_KEY}\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = ${VALID_KEY_2}\nEndpoint = 192.0.2.1:70000`)
    ),
    /port/i
  );
  assert.match(
    wgClientConfigProblem(
      parseWgQuick(`[Interface]\nPrivateKey = ${VALID_KEY}\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = ${VALID_KEY_2}\nEndpoint = 192.0.2.1:51820\nAllowedIPs = 999.0.0.0/8`)
    ),
    /AllowedIPs/i
  );
  assert.equal(
    wgClientConfigProblem(
      parseWgQuick(`[Interface]\nPrivateKey = ${VALID_KEY}\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = ${VALID_KEY_2}\nEndpoint = 192.0.2.1:51820\nAllowedIPs = 0.0.0.0/0`)
    ),
    ''
  );
});

test('VPN-09: clientRows labels active vs standby when multiple full-tunnel WG clients are enabled', () => {
  const mk = (id: string, allowedIps: string[], disabled = false) => ({
    id,
    name: id,
    role: 'client' as const,
    disabled,
    addresses: ['10.0.0.2/32'],
    listenPort: '',
    peers: [{ id: 'p1', description: id, publicKey: VALID_KEY, endpoint: '192.0.2.1:51820', allowedIps }]
  });
  const three = [mk('vpnc_a', ['0.0.0.0/0']), mk('vpnc_b', ['0.0.0.0/0']), mk('vpnc_c', ['10.20.0.0/24'])];
  // The router decides which one has the route (the last one started, not the first in the list).
  const rows = clientRows(three, [], 'vpnc_b');
  assert.equal(rows.find((r) => r.id === 'vpnc_a')?.routeRole, 'standby');
  assert.equal(rows.find((r) => r.id === 'vpnc_b')?.routeRole, 'active');
  assert.ok(clientRows(three, [], 'eth1').every((r) => r.routeRole === undefined), 'neither has it: no claim');
  assert.ok(clientRows(three, []).every((r) => r.routeRole === undefined), 'not known: no claim');
  assert.equal(rows.find((r) => r.id === 'vpnc_c')?.routeRole, undefined);
  const single = clientRows([mk('vpnc_a', ['0.0.0.0/0']), mk('vpnc_b', ['0.0.0.0/0'], true)], [], 'vpnc_a');
  assert.equal(single.find((r) => r.id === 'vpnc_a')?.routeRole, undefined);
});

test('VPN-06: OpenVPN add/toggle/delete triggers rc.init openvpn restart', async () => {
  const r = createMockRouter({
    uci: { openvpn: {}, network: {}, firewall: {}, pbr: {} },
    handlers: {
      'file.write': () => ({}),
      'rc.init': () => ({})
    }
  });
  try {
    await addOvpnClient('office', 'client\ndev tun\nremote vpn.example 1194\n');
    assert.equal(r.calls.some((c) => c.object === 'rc' && c.method === 'init' && c.params.name === 'openvpn' && c.params.action === 'restart'), true);
    r.calls.length = 0;
    await setOvpnEnabled('office', false);
    assert.equal(r.calls.some((c) => c.object === 'rc' && c.method === 'init' && c.params.name === 'openvpn' && c.params.action === 'restart'), true);
    r.calls.length = 0;
    await deleteOvpn('office');
    assert.equal(r.calls.some((c) => c.object === 'rc' && c.method === 'init' && c.params.name === 'openvpn' && c.params.action === 'restart'), true);
  } finally {
    r.restore();
  }
});

test('VPN-02: addPeer waits for wg show all public-key after bouncing interface', async () => {
  let wgKeyCalls = 0;
  const r = createMockRouter({
    uci: {
      network: {
        wg0: { '.type': 'interface', proto: 'wireguard', addresses: ['10.66.66.1/24'] }
      },
      firewall: {},
      openvpn: {},
      pbr: {}
    },
    handlers: {
      'file.exec': (params) => {
        const args = Array.isArray(params.params) ? params.params.map(String) : [];
        if (String(params.command).includes('wg') && args.includes('public-key')) {
          wgKeyCalls++;
          return { code: 0, stdout: wgKeyCalls >= 2 ? `wg0\t${VALID_KEY}\n` : '' };
        }
        return { code: 0, stdout: '' };
      }
    }
  });
  try {
    await addPeer('wg0', 'phone', VALID_KEY_2, '10.66.66.2/32');
    assert.equal(wgKeyCalls >= 2, true);
  } finally {
    r.restore();
  }
});

test('WAN-06: /32 static WAN stages flux_wan_gw onlink default route and removes it when leaving /32', async () => {
  const r = createMockRouter({
    uci: {
      network: {
        wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1' }
      },
      wireless: {}
    },
    handlers: {
      'network.interface.dump': () => ({ interface: [{ interface: 'wan', up: true, route: [{ target: '0.0.0.0' }] }] })
    }
  });
  try {
    await stageWan({
      iface: 'wan',
      proto: 'static',
      username: '',
      password: '',
      ipaddr: '203.0.113.77',
      netmask: '255.255.255.255',
      gateway: '203.0.113.1',
      peerdns: true,
      dns: '',
      device: 'eth1',
      vlanId: '',
      macaddr: '',
      mtu: ''
    });
    assert.equal(r.uci.network?.flux_wan_gw?.['.type'], 'route');
    assert.equal(r.uci.network?.flux_wan_gw?.gateway, '203.0.113.1');
    assert.equal(r.uci.network?.flux_wan_gw?.onlink, '1');
    assert.equal(r.uci.network?.wan?.gateway, undefined);
    const loaded = await loadWan();
    assert.equal(loaded.gateway, '203.0.113.1');

    await stageWan({
      iface: 'wan',
      proto: 'dhcp',
      username: '',
      password: '',
      ipaddr: '',
      netmask: '255.255.255.0',
      gateway: '',
      peerdns: true,
      dns: '',
      device: 'eth1',
      vlanId: '',
      macaddr: '',
      mtu: ''
    });
    assert.equal(r.uci.network?.flux_wan_gw, undefined);
  } finally {
    r.restore();
  }
});

test('CFG-01: configureBeaconTimeAndCountry does not prepend gatewayIp on the Gateway itself', async () => {
  const r = createMockRouter({
    uci: {
      system: {
        cfg01: { '.type': 'system' },
        ntp: { '.type': 'timeserver', enabled: '1', server: ['192.168.1.1', '0.openwrt.pool.ntp.org'] }
      }
    }
  });
  try {
    await configureBeaconTimeAndCountry({
      gatewayIp: '192.168.1.1',
      applyTimezone: false,
      applyCountry: false,
      isGateway: true
    });
    assert.deepEqual(r.uci.system?.ntp?.server, ['0.openwrt.pool.ntp.org']);
  } finally {
    r.restore();
  }
});

test('COMBO-07: syncSingleAdoptedBeacon refuses while Gateway rollback confirm is active', async () => {
  resetConfirm();
  confirmState.set({
    active: true,
    seconds: 60,
    totalSeconds: 60,
    label: 'Wi-Fi',
    probing: false,
    reachable: true,
    lifecycle: 'applied-pending-confirm',
    warnings: []
  });
  try {
    const res = await syncSingleAdoptedBeacon('192.168.1.2');
    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /kept or reverted/i);
  } finally {
    resetConfirm();
  }
});

test('COMBO-07: syncSingleAdoptedBeacon refuses when flux.mesh status reports rollback_pending', async () => {
  resetConfirm();
  const r = createMockRouter({
    handlers: {
      'flux.mesh.status': () => ({ role: 'controller', rollback_pending: true })
    }
  });
  try {
    const res = await syncSingleAdoptedBeacon('192.168.1.2');
    assert.equal(res.ok, false);
    assert.match(res.error ?? '', /kept or reverted/i);
  } finally {
    r.restore();
  }
});

test('DDNS-01/DDNS-02/DDNS-04: loadDdns merges flux.ddns.status and ACL stays admin-only', async () => {
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as {
    flux: { read: { ubus: Record<string, string[]> } };
    'flux-readonly': { read: { ubus: Record<string, string[]> } };
  };
  assert.deepEqual(acl.flux.read.ubus['flux.ddns'], ['status']);
  assert.equal(acl['flux-readonly'].read.ubus['flux.ddns'], undefined);

  const r = createMockRouter({
    stats: { [DDNS_UPDATER]: { type: 'file', size: 100 } },
    uci: {
      ddns: {
        home: { '.type': 'service', enabled: '1', service_name: 'duckdns.org', lookup_host: 'home.example.com' },
        bad: { '.type': 'service', enabled: '1', service_name: 'duckdns.org', lookup_host: 'bad.example.com' }
      }
    },
    handlers: {
      'flux.ddns.status': () => ({
        ok: true,
        services: {
          home: { state: 'ok', lastIp: '203.0.113.55', lastUpdate: '1767312000', error: '' },
          bad: { state: 'auth_error', lastIp: '', lastUpdate: '', error: 'Authentication refused by provider' }
        }
      })
    }
  });
  try {
    const st = await loadDdns();
    const home = st.services.find((s) => s.id === 'home');
    const bad = st.services.find((s) => s.id === 'bad');
    assert.equal(home?.state, 'ok');
    assert.equal(home?.lastIp, '203.0.113.55');
    assert.equal(bad?.state, 'auth_error');
    assert.equal(bad?.statusError, 'Authentication refused by provider');
  } finally {
    r.restore();
  }
});
