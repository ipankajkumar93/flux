// Turning a router into an access point must not take the main router off the network, form a loop, or leave half
// of a change behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRouterMode, applyWiredAp, applyWirelessWds, gatewayAnswers, loadApState } from '../src/lib/apMode';
import { checkJoin, joinNetwork, type ScanResult } from '../src/lib/repeater';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const ARP = 'IP address       HW type     Flags       HW address            Mask     Device\n';
const row = (ip: string, flags: string) => `${ip}   0x1   ${flags}   aa:bb:cc:00:00:07   *   br-lan\n`;

function router(arp = '', bridge: Record<string, unknown> = {}) {
  return createMockRouter({
    files: { '/proc/net/arp': ARP + arp },
    uci: {
      network: {
        br: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'], ...bridge },
        lan: {
          '.type': 'interface',
          proto: 'static',
          device: 'br-lan',
          ipaddr: '192.168.1.1',
          netmask: '255.255.255.0'
        },
        wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1' }
      },
      dhcp: { lan: { '.type': 'dhcp', ignore: '0' } },
      flux: {},
      firewall: { wan: { '.type': 'zone', name: 'wan', network: ['wan'] } },
      wireless: { radio0: { '.type': 'wifi-device', band: '5g' } }
    }
  });
}
const lan = {
  lanProto: 'static' as const,
  lanIp: '192.168.1.7',
  lanNetmask: '255.255.255.0',
  lanGateway: '192.168.1.1',
  lanDns: '192.168.1.1',
  disableServices: true
};
const wired = {
  includeWanPort: false,
  syncWifi: false,
  wifiSsid: '',
  wifiEncryption: 'psk2',
  wifiKey: '',
  fastRoaming: false
};
const uplink: ScanResult = {
  ssid: 'Main',
  signal: 4,
  locked: true,
  bssid: 'AA:BB:CC:DD:EE:FF',
  radio: 'radio0',
  bandLabel: '5 GHz',
  encryption: 'psk2'
};
const wrote = (r: ReturnType<typeof router>) =>
  r.calls.some((c) => ['set', 'add', 'delete', 'apply'].includes(c.method));

test('an address of the main router, of another device or outside the network is refused, nothing is written', async () => {
  const r = router(row('192.168.1.7', '0x2'));
  try {
    const state = await loadApState();
    const wds = { state, uplink, uplinkKey: 'ValidPass1!' };
    for (const [over, why] of [
      [{ lanIp: '192.168.1.1' }, /address of the main router/],
      [{ lanGateway: '192.168.5.1' }, /not in the same network/],
      [{ lanIp: '192.168.1.255' }, /cannot be the address/],
      [{}, /AA:BB:CC:00:00:07.*192\.168\.1\.7/]
    ] as const) {
      await assert.rejects(() => applyWiredAp({ state, ...lan, ...wired, ...over }), why);
      await assert.rejects(() => applyWirelessWds({ ...wds, ...lan, ...over }), why);
    }
    assert.ok(!wrote(r));
  } finally {
    r.restore();
  }
});

test('a device that did not answer (no MAC known) does not block the address', async () => {
  const r = router(row('192.168.1.7', '0x0') + row('192.168.1.70', '0x2'));
  try {
    await applyWiredAp({ state: await loadApState(), ...lan, ...wired });
    assert.equal(r.uci.network!.lan!.ipaddr, '192.168.1.7');
  } finally {
    r.restore();
  }
});

test('the wireless bridge switches loop protection on, and only its own goes away again', async () => {
  const r = router();
  try {
    await applyWirelessWds({ state: await loadApState(), uplink, uplinkKey: 'ValidPass1!', ...lan });
    assert.equal(r.uci.network!.br!.stp, '1');
    assert.equal(r.uci.flux!.wds!.stp_dev, 'br-lan');
    await applyRouterMode(await loadApState(), '192.168.1.1', '255.255.255.0');
    assert.equal(r.uci.network!.br!.stp, undefined);
    assert.equal(r.uci.network!.br!.forward_delay, undefined);
    assert.equal(r.uci.flux!.wds, undefined);
  } finally {
    r.restore();
  }
  const mine = router('', { stp: '1' });
  try {
    await applyWirelessWds({ state: await loadApState(), uplink, uplinkKey: 'ValidPass1!', ...lan });
    assert.equal(mine.uci.flux!.wds, undefined);
    await applyRouterMode(await loadApState(), '192.168.1.1', '255.255.255.0');
    assert.equal(mine.uci.network!.br!.stp, '1', 'loop protection of the user stays');
  } finally {
    mine.restore();
  }
});

test('a network that cannot be joined is refused; a LAN without a bridge cannot carry a link', async () => {
  const r = router('', { name: 'br-other' });
  try {
    const o = { state: await loadApState(), uplink, uplinkKey: 'ValidPass1!', ...lan };
    await assert.rejects(
      () => applyWirelessWds({ ...o, uplink: { ...uplink, unsupported: 'Enterprise' } }),
      /Enterprise/
    );
    await assert.rejects(() => applyWirelessWds({ ...o, uplink: { ...uplink, ssid: '' } }), /name/);
    assert.ok(!wrote(r));
    await assert.rejects(() => applyWirelessWds(o), /not a bridge/);
    assert.ok(
      r.calls.some((c) => c.method === 'revert'),
      'what was staged is taken back'
    );
    assert.ok(!r.calls.some((c) => c.method === 'apply'));
  } finally {
    r.restore();
  }
});

test('changes from LuCI are not swept along, and a failed step leaves nothing staged', async () => {
  const r = router();
  try {
    const state = await loadApState();
    r.handlers['uci.changes'] = () => ({ changes: { network: [['set', 'lan', 'mtu', '1400']] } });
    await assert.rejects(() => applyWiredAp({ state, ...lan, ...wired }), /outside Flux.*network/);
    assert.ok(!wrote(r));
    delete r.handlers['uci.changes'];
    r.handlers['uci.apply'] = () => ubusError(6);
    await assert.rejects(() => applyWiredAp({ state, ...lan, ...wired }));
    const undone = r.calls.filter((c) => c.method === 'revert').map((c) => c.params.config);
    assert.deepEqual([...new Set(undone)], ['network', 'dhcp', 'wireless', 'flux']);
  } finally {
    r.restore();
  }
});

test('the uplink over Wi-Fi stands behind a cable, and a network with the same addresses is named', async () => {
  const r = router();
  const v4 = (address: string) => [{ address, mask: 24 }];
  const dump = (wwan: string) => () => ({
    interface: [
      { interface: 'lan', up: true, l3_device: 'br-lan', 'ipv4-address': v4('192.168.1.1') },
      { interface: 'wwan', up: true, l3_device: 'phy0-sta0', 'ipv4-address': v4(wwan) }
    ]
  });
  try {
    await joinNetwork(uplink, 'ValidPass1!');
    assert.equal(r.uci.network!.wwan!.metric, '100');
    r.uci.network!.wwan!.metric = '20'; // set by Two internet lines
    await joinNetwork(uplink, 'ValidPass1!');
    assert.equal(r.uci.network!.wwan!.metric, '20');

    r.handlers['network.interface.wwan.status'] = () => ({ up: true, 'ipv4-address': v4('192.168.1.50') });
    r.handlers['network.interface.dump'] = dump('192.168.1.50');
    const same = await checkJoin('', 10);
    assert.equal(same.up, true);
    assert.match(same.warnings.join(), /same addresses as this router \(192\.168\.1\.1\/24\)/);
    r.handlers['network.interface.dump'] = dump('10.0.0.5');
    assert.deepEqual((await checkJoin('fw', 10)).warnings, ['fw']);
    r.handlers['network.interface.wwan.status'] = () => ({ up: false });
    assert.match((await checkJoin('', 10)).warnings.join(), /password may be wrong/);
  } finally {
    r.restore();
  }
});

test('the main router is asked more than once: a new link needs a moment', async () => {
  const r = router();
  let n = 0;
  r.handlers['file.exec'] = () => ({ code: ++n < 2 ? 1 : 0, stdout: '' });
  try {
    assert.equal(await gatewayAnswers('192.168.1.1', undefined, 3), true);
    assert.equal(n, 2);
    r.handlers['file.exec'] = () => ({ code: 1, stdout: '' });
    assert.equal(await gatewayAnswers('192.168.1.1', undefined, 1), false);
  } finally {
    r.restore();
  }
});
