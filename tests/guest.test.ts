import test from 'node:test';
import assert from 'node:assert/strict';
import { findSubnetClash, suggestFreeSubnet } from '../src/lib/segmentsModel';
import { formatDhcpPoolRange, formatSubnetRange } from '../src/lib/validate';
import { fixture } from './helpers/fixture';

test('guest subnet picker adapts to whatever LAN address the router uses and skips WAN overlaps', () => {
  assert.equal(
    suggestFreeSubnet(
      {
        network: {
          lan: { '.type': 'interface', ipaddr: '192.168.0.1', netmask: '255.255.255.0' }
        },
        dhcp: {},
        wireless: {},
        firewall: {}
      },
      2
    ),
    '192.168.2.1'
  );

  assert.equal(
    suggestFreeSubnet(
      {
        network: {
          lan: { '.type': 'interface', ipaddr: '10.0.0.1', netmask: '255.255.255.0' }
        },
        dhcp: {},
        wireless: {},
        firewall: {}
      },
      2
    ),
    '10.0.2.1'
  );

  // Main router on 10.0.0.1/24 and DHCP WWAN on 10.0.2.x -> skips to 10.0.3.1
  assert.equal(
    suggestFreeSubnet(
      {
        network: {
          lan: { '.type': 'interface', ipaddr: '10.0.0.1', netmask: '255.255.255.0' },
          wwan: { '.type': 'interface', proto: 'dhcp' }
        },
        dhcp: {},
        wireless: {},
        firewall: {}
      },
      2,
      fixture({ interface: [{ interface: 'wwan', 'ipv4-address': [{ address: '10.0.2.42', mask: 24 }] }] })
    ),
    '10.0.3.1'
  );

  // Detect live clash if WAN later lands on an already-created guest subnet
  const clash = findSubnetClash(
    '10.0.2.1',
    '255.255.255.0',
    {
      network: {
        lan: { '.type': 'interface', ipaddr: '10.0.0.1', netmask: '255.255.255.0' },
        guest: { '.type': 'interface', ipaddr: '10.0.2.1', netmask: '255.255.255.0' }
      },
      dhcp: {},
      wireless: {},
      firewall: {}
    },
    'guest',
    fixture({ interface: [{ interface: 'wan', 'ipv4-address': [{ address: '10.0.2.90', mask: 24 }] }] })
  );
  assert.equal(clash?.source, 'active interface wan');
});

test('formatSubnetRange and formatDhcpPoolRange format arbitrary subnets and masks cleanly', () => {
  assert.equal(formatSubnetRange('10.0.3.1', '255.255.255.0'), '10.0.3.0/24 (10.0.3.1 – 10.0.3.254)');
  assert.equal(formatSubnetRange('192.168.0.123', 24), '192.168.0.0/24 (192.168.0.1 – 192.168.0.254)');
  assert.equal(formatDhcpPoolRange('10.0.3.1', '255.255.255.0', '100', '150'), '10.0.3.100 – 10.0.3.249');
  assert.equal(formatDhcpPoolRange('172.16.0.1', '255.255.255.128', '20', '200'), '172.16.0.20 – 172.16.0.126');
});
