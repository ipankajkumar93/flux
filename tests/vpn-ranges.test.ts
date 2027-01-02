// HW-69: a WireGuard range inside one of the router's own networks takes over its route (as HW-64). Refused before
// anything is written: the server's range, a device's allowed address, and both kinds in an imported config.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { addPeer, addWgClient, createWgServer } from '../src/lib/vpn';

const KEY = `${'A'.repeat(43)}=`;
const router = () =>
  createMockRouter({
    stats: { '/lib/netifd/proto/wireguard.sh': { type: 'file' } },
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1/24' },
        guest: { '.type': 'interface', proto: 'static', ipaddr: '192.168.30.1', netmask: '255.255.255.0' },
        vpnc_first: { '.type': 'interface', proto: 'wireguard', addresses: ['10.14.0.2/16'] }
      },
      firewall: {
        zl: { '.type': 'zone', name: 'lan', network: ['lan'] },
        zw: { '.type': 'zone', name: 'wan', network: ['wwan'], masq: '1' }
      }
    },
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          { interface: 'lan', up: true, l3_device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] },
          { interface: 'wwan', up: true, l3_device: 'sta0', 'ipv4-address': [{ address: '192.168.0.210', mask: 24 }] },
          {
            interface: 'vpnc_first',
            up: true,
            l3_device: 'vpnc_first',
            'ipv4-address': [{ address: '10.14.0.2', mask: 16 }]
          }
        ]
      })
    }
  });
const wrote = (r: ReturnType<typeof router>) =>
  r.calls.filter((c) => c.object === 'uci' && ['set', 'add', 'delete', 'apply', 'commit'].includes(c.method)).length;
const quick = (address: string, allowed: string) =>
  `[Interface]\nPrivateKey = ${KEY}\nAddress = ${address}\n[Peer]\nPublicKey = ${KEY}\nEndpoint = vpn.example:51820\nAllowedIPs = ${allowed}\n`;

test('HW-69: a server range that is no address or overlaps a network is refused and named', async () => {
  const r = router();
  try {
    for (const [range, why] of [
      ['192.168.1.1/24', /"lan".*192\.168\.1\.0\/24/],
      ['192.168.1.1/25', /"lan"/],
      ['192.168.0.1/16', /"lan"|"guest"|"wwan"/],
      ['192.168.30.5/24', /"guest"/],
      ['192.168.0.9/24', /"wwan"/],
      ['10.14.3.1/24', /"vpnc_first"/],
      ['10.66.66.1', /with a prefix/],
      ['10.66.66.0/24', /network address/],
      ['10.66.66.255/24', /broadcast/],
      ['office', /with a prefix/],
      ['', /with a prefix/]
    ] as const)
      await assert.rejects(() => createWgServer(range, '51820'), why, range);
    assert.equal(wrote(r), 0);
    await createWgServer('10.66.66.1/24', '51820');
    assert.deepEqual(r.uci.network!.wg0!.addresses, ['10.66.66.1/24']);
  } finally {
    r.restore();
  }
});

test('HW-69: a device address inside another network is refused, one inside the VPN is taken', async () => {
  const r = router();
  try {
    await createWgServer('10.66.66.1/24', '51820');
    const before = wrote(r);
    await assert.rejects(() => addPeer('wg0', 'phone', KEY, '192.168.1.0/24'), /"lan"/);
    await assert.rejects(() => addPeer('wg0', 'phone', KEY, '192.168.1.132/32'), /"lan"/);
    assert.equal(wrote(r), before);
    await addPeer('wg0', 'phone', KEY, '10.66.66.2/32');
    await addPeer('wg0', 'office', KEY, '172.20.0.0/24'); // a network behind the device
    assert.equal(Object.values(r.uci.network!).filter((s) => s['.type'] === 'wireguard_wg0').length, 2);
  } finally {
    r.restore();
  }
});

test('HW-69: an imported config whose address or AllowedIPs is a network at home is refused', async () => {
  const r = router();
  try {
    await assert.rejects(() => addWgClient('Office', quick('192.168.1.9/32', '0.0.0.0/0')), /"lan"/);
    await assert.rejects(
      () => addWgClient('Office', quick('10.7.0.2/32', '10.7.0.0/24, 192.168.1.0/24')),
      /"lan".*other end/
    );
    await assert.rejects(() => addWgClient('Office', quick('10.7.0.2/32', '192.168.0.4/32')), /"wwan"/);
    await assert.rejects(() => addWgClient('Office', quick('tunnel', '0.0.0.0/0')), /tunnel/);
    await assert.rejects(() => addWgClient('Office', quick('10.7.0.2/32', 'everything')), /everything/);
    assert.equal(wrote(r), 0);
  } finally {
    r.restore();
  }
});

test('usual provider configs still import: full tunnel, IPv6, no prefix, a wider range, the same range as another client', async () => {
  const r = router();
  try {
    await addWgClient('A', quick('10.7.0.2/32, fd00:7::2/128', '0.0.0.0/0, ::/0'));
    await addWgClient('B', quick('10.8.0.2', '192.168.0.0/16, 10.8.0.1'));
    await addWgClient('C', quick('10.14.0.2/16', '0.0.0.0/1, 128.0.0.0/1'));
    assert.deepEqual(r.uci.network!.vpnc_c!.addresses, ['10.14.0.2/16']);
  } finally {
    r.restore();
  }
});
