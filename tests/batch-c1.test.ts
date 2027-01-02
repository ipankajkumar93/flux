// Regression tests for Batch C1 Gateway HIL fixes:
// CFG-01 (offload bypass on Adopted AP), CFG-04 (findings for disabled radio),
// PAR-07 (moving a device between people), LAN-04 (DHCP pool containing only router IP),
// TS-02 (CGNAT clash on any up non-LAN interface), LOG-03 (/proc/net/route parser).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { auditRouterSnapshot } from '../src/lib/audit';
import { lanProblem, type LanCfg } from '../src/lib/lan';
import { findCgnatUplinkIp, parseKernelRoutes } from '../src/lib/net';
import { savePerson } from '../src/lib/people';
import { createMockRouter } from './helpers/mockRouter';

test('CFG-01/CFG-04: audit skips offload-bypasses-sqm on Adopted AP and skips SSIDs on disabled radios', () => {
  const base = {
    ip: '192.168.1.2',
    name: 'AP',
    role: 'adopt' as const,
    profileRev: 'rev1',
    firewall: { def: { '.type': 'defaults', flow_offloading: '1' } },
    sqm: { eth1: { '.type': 'queue', enabled: '1' } },
    wireless: {
      radio0: { '.type': 'wifi-device', disabled: '1', band: '2g' },
      ap_old: {
        '.type': 'wifi-iface',
        device: 'radio0',
        mode: 'ap',
        network: 'lan',
        ssid: 'FluxHIL-Old',
        encryption: 'psk',
        key: '12345678',
        wps_pushbutton: '1'
      }
    },
    dhcp: {},
    system: {},
    uhttpd: {},
    network: {},
    dropbear: {},
    flux: {}
  };
  const findings = auditRouterSnapshot(base, { gatewayIp: '192.168.1.1' }).findings;
  assert.equal(
    findings.some((f) => f.ruleId === 'offload-bypasses-sqm'),
    false
  );
  assert.equal(
    findings.some((f) => f.title.includes('FluxHIL-Old')),
    false
  );

  const gwFindings = auditRouterSnapshot({ ...base, role: 'gateway' }, { gatewayIp: '192.168.1.1' }).findings;
  assert.equal(
    gwFindings.some((f) => f.ruleId === 'offload-bypasses-sqm'),
    true
  );
});

test('PAR-07: moving a device to another person removes it from the previous person', async () => {
  const router = createMockRouter({
    uci: {
      flux: {
        p_alice: { '.type': 'person', name: 'Alice', mac: ['02:00:5E:44:55:66', '80:CA:00:00:00:01'] },
        p_bob: { '.type': 'person', name: 'Bob', mac: ['80:CA:00:00:00:02'] }
      },
      firewall: {}
    }
  });
  try {
    await savePerson({ id: 'p_bob', name: 'Bob', macs: ['80:CA:00:00:00:02', '02:00:5e:44:55:66'] });
    const aliceMacs = router.uci.flux.p_alice?.mac as string[];
    const bobMacs = router.uci.flux.p_bob?.mac as string[];
    assert.deepEqual(aliceMacs, ['80:CA:00:00:00:01']);
    assert.deepEqual(bobMacs, ['02:00:5E:44:55:66', '80:CA:00:00:00:02']);
  } finally {
    router.restore();
  }
});

test('LAN-04: DHCP pool containing only the router address is refused', () => {
  const cfg: LanCfg = {
    ipaddr: '192.168.1.1',
    netmask: '255.255.255.0',
    dhcp: true,
    start: '1',
    limit: '1',
    leasetime: '12h',
    dhcpDnsOption: ''
  };
  assert.match(lanProblem(cfg), /router.*own address/i);
  assert.equal(lanProblem({ ...cfg, start: '10', limit: '1' }), '');
  assert.equal(lanProblem({ ...cfg, start: '1', limit: '254' }), '');
});

test('TS-02: findCgnatUplinkIp detects 100.64/10 even on a secondary up WAN interface', async () => {
  const router = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          { interface: 'lan', up: true, 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], route: [] },
          {
            interface: 'wwan',
            up: true,
            'ipv4-address': [{ address: '192.168.0.10', mask: 24 }],
            route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.0.1' }]
          },
          { interface: 'wan', up: true, 'ipv4-address': [{ address: '100.64.5.9', mask: 24 }], route: [] }
        ]
      })
    }
  });
  try {
    assert.equal(await findCgnatUplinkIp(), '100.64.5.9');
  } finally {
    router.restore();
  }
});

test('LOG-03: parseKernelRoutes parses /proc/net/route entries and ACL allows /proc/*/net/route', () => {
  const sample = [
    'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
    'phy1-sta0\t00000000\t0100A8C0\t0003\t0\t0\t0\t00000000\t0\t0\t0',
    'br-lan\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0'
  ].join('\n');
  assert.deepEqual(parseKernelRoutes(sample), [
    { iface: 'phy1-sta0', target: '0.0.0.0/0', gateway: '192.168.0.1', metric: 0 },
    { iface: 'br-lan', target: '192.168.1.0/24', gateway: 'direct', metric: 0 }
  ]);
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as {
    flux: { read: { file: Record<string, string[]> } };
  };
  assert.deepEqual(acl.flux.read.file['/proc/*/net/route'], ['read']);
});
