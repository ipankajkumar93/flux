// What the forms of Internet, Local Network and Local Names refuse (WAN-05, WAN-06, LAN-03, DNS-02; HW-135, HW-136).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cnameProblem, lanProblem, type LanCfg } from '../src/lib/lan';
import { collectExistingSubnets } from '../src/lib/segmentsModel';
import { wanProblem, type WanCfg } from '../src/lib/wan';

const wan = (ipaddr: string, netmask: string, gateway: string): string =>
  wanProblem({
    proto: 'static',
    ipaddr,
    netmask,
    gateway,
    username: '',
    password: '',
    peerdns: true,
    dns: '',
    device: '',
    vlanId: '',
    macaddr: '',
    mtu: ''
  } satisfies WanCfg);
const lan = (ipaddr: string, netmask = '255.255.255.0'): string =>
  lanProblem({
    ipaddr,
    netmask,
    dhcp: false,
    start: '100',
    limit: '150',
    leasetime: '12h',
    dhcpDnsOption: ''
  } satisfies LanCfg);

test('a static WAN: the gateway is another device in the same network', () => {
  assert.equal(wan('203.0.113.42', '255.255.255.0', '203.0.113.1'), '');
  assert.equal(wan('203.0.113.41', '255.255.255.252', '203.0.113.42'), '');
  assert.match(wan('203.0.113.42', '255.255.255.0', '198.51.100.1'), /not a device address in 203\.0\.113\.0\/24/);
  assert.match(wan('203.0.113.42', '255.255.255.252', '203.0.113.46'), /203\.0\.113\.40\/30/);
  assert.match(wan('203.0.113.42', '255.255.255.0', '203.0.113.42'), /cannot be the same/);
  assert.match(wan('203.0.113.42', '255.255.255.0', '203.0.113.255'), /not a device address/);
  // A line with two addresses has no network address; a single address has its gateway outside.
  assert.equal(wan('203.0.113.0', '255.255.255.254', '203.0.113.1'), '');
  assert.equal(wan('203.0.113.42', '255.255.255.255', '198.51.100.1'), '');
});
test('network, broadcast, loopback and multicast are no address for a router', () => {
  assert.match(wan('203.0.113.0', '255.255.255.0', '203.0.113.1'), /network address/);
  assert.match(wan('203.0.113.127', '255.255.255.128', '203.0.113.1'), /broadcast address/);
  assert.equal(lan('192.168.1.1'), '');
  assert.equal(lan('192.168.0.255', '255.255.254.0') + lan('10.0.1.0', '255.255.0.0'), '', 'the mask decides');
  assert.match(lan('192.168.1.0'), /network address/);
  assert.match(lan('192.168.1.255'), /broadcast address/);
  for (const ip of ['127.0.0.1', '224.0.0.1', '0.0.0.0', '255.255.255.255'])
    assert.match(lan(ip), /cannot be the address/);
});
test('an alias that would stop dnsmasq is refused', () => {
  const have = [
    { cname: 'b.lan', target: 'c.lan' },
    { cname: 'c.lan', target: 'nas.lan' }
  ];
  assert.equal(cnameProblem('plex.lan', 'nas.lan', have), '');
  assert.equal(cnameProblem('a.lan', 'b.lan', have), '', 'a chain is fine');
  assert.match(cnameProblem('same.lan', 'same.lan', []), /point back to itself/);
  assert.match(
    cnameProblem('nas.lan', 'B.lan.', have),
    /point back to itself/,
    'over other aliases, any case, final dot'
  );
  assert.match(cnameProblem('B.LAN', 'x.lan', have), /already exists/);
  assert.match(cnameProblem('a.lan', '192.168.1.5', []), /Enter valid alias/);
  // A loop somebody made by hand does not hang the check.
  assert.equal(
    cnameProblem('a.lan', 'x.lan', [
      { cname: 'x.lan', target: 'y.lan' },
      { cname: 'y.lan', target: 'x.lan' }
    ]),
    ''
  );
});
test('the ranges in use include every address of a list and a tunnel that is off', () => {
  const nets = collectExistingSubnets({
    network: {
      seg: { '.type': 'interface', proto: 'static', ipaddr: ['10.1.1.1/24', '10.2.2.1/25'] },
      vpn: {
        '.type': 'interface',
        proto: 'wireguard',
        disabled: '1',
        addresses: ['10.78.5.1/24', 'fd00::1/64', '10.9.0.2']
      }
    },
    dhcp: {},
    wireless: {},
    firewall: {}
  });
  assert.deepEqual(
    nets.map((n) => `${n.source} ${n.ip} ${n.mask}`),
    [
      'interface seg 10.1.1.1 255.255.255.0',
      'interface seg 10.2.2.1 255.255.255.128',
      'interface vpn 10.78.5.1 255.255.255.0',
      'interface vpn 10.9.0.2 255.255.255.255'
    ]
  );
});
