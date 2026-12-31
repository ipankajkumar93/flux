// LAN screen logic split out in U-R5f: lease presets and search, the form checks and change list
// before Apply, the interface button guard, pool inputs, and the page load / preflight with fake deps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveLan, type ActiveLease, type LanCfg, type NetInterfaceStatus } from '../src/lib/lan';
import { createMockRouter } from './helpers/mockRouter';
import {
  LAN_LUCI,
  filterLeases,
  ifaceActionGate,
  ifaceSettled,
  lanDiffs,
  lanFormProblem,
  leaseExpiresText,
  leaseMatches,
  poolFromCfg,
  routeIfOptions
} from '../src/lib/lanView';
import { fetchLanPage, lanPreflight } from '../src/lib/lanRun';

const lan = (over: Partial<LanCfg> = {}): LanCfg => ({
  ipaddr: '192.168.1.1',
  netmask: '255.255.255.0',
  dhcp: true,
  start: '100',
  limit: '150',
  leasetime: '12h',
  dhcpDnsOption: '',
  ...over
});
const pool = { fromOctet: '100', toOctet: '249', poolBlock: '192.168.1.', poolCrossesBlock: false };

test('leaseMatches accepts every dnsmasq spelling of a preset', () => {
  for (const [v, p] of [
    ['1h', '1h'],
    ['60m', '1h'],
    ['3600s', '1h'],
    ['720m', '12h'],
    [' 1D ', '24h'],
    ['86400', '24h'],
    ['1w', '7d'],
    ['168h', '7d']
  ] as const) {
    assert.equal(leaseMatches(v, p), true, `${v} = ${p}`);
  }
  assert.equal(leaseMatches('2h', '1h'), false);
  assert.equal(leaseMatches('12h', '24h'), false);
});

test('filterLeases matches hostname, IP or MAC, case-insensitive; blank query keeps all', () => {
  const ls: ActiveLease[] = [
    { mac: 'AA:BB:CC:00:00:01', ip: '192.168.1.10', hostname: 'NAS', expiresSec: 600 },
    { mac: 'aa:bb:cc:00:00:02', ip: '192.168.1.11', hostname: '', expiresSec: 0 }
  ];
  assert.equal(filterLeases(ls, '  ').length, 2);
  assert.deepEqual(
    filterLeases(ls, 'nas').map((l) => l.ip),
    ['192.168.1.10']
  );
  assert.deepEqual(
    filterLeases(ls, '00:02').map((l) => l.ip),
    ['192.168.1.11']
  );
  assert.equal(leaseExpiresText(600), '10m');
  assert.equal(leaseExpiresText(0), '—');
});

test('routeIfOptions: reported interfaces, the current choice, then lan, without duplicates', () => {
  const ifs = [{ name: 'lan' }, { name: 'wan' }, { name: '' }] as NetInterfaceStatus[];
  assert.deepEqual(routeIfOptions(ifs, 'vpn'), ['lan', 'wan', 'vpn']);
  assert.deepEqual(routeIfOptions([], ''), ['lan']);
});

test('lanFormProblem: address, mask, pool and lease time; a pool spanning blocks is not re-checked', () => {
  assert.equal(lanFormProblem(lan(), pool), '');
  assert.match(lanFormProblem(lan({ ipaddr: '192.168.1' }), pool), /valid router address/);
  assert.match(lanFormProblem(lan({ netmask: '255.0.255.0' }), pool), /valid subnet mask/);
  assert.match(lanFormProblem(lan({ ipaddr: '192.168.1.255' }), pool), /broadcast address/);
  assert.notEqual(lanFormProblem(lan(), { ...pool, fromOctet: '250', toOctet: '100' }), '');
  assert.equal(lanFormProblem(lan(), { ...pool, fromOctet: '250', toOctet: '100', poolCrossesBlock: true }), '');
  assert.match(lanFormProblem(lan({ leasetime: 'forever' }), pool), /Lease time/);
  assert.equal(lanFormProblem(lan({ dhcp: false, leasetime: 'forever' }), { ...pool, fromOctet: 'x' }), '');
});

test('lanDiffs lists each changed field in order', () => {
  assert.deepEqual(lanDiffs(lan(), lan()), []);
  const d = lanDiffs(
    lan(),
    lan({ ipaddr: '10.0.0.1', netmask: '255.255.0.0', leasetime: '24h', dhcpDnsOption: '1.1.1.1' })
  );
  assert.deepEqual(
    d.map((x) => x.label),
    ['Router address', 'Subnet mask', 'DHCP pool', 'Lease time', 'Custom DNS']
  );
  assert.deepEqual(d[4], { label: 'Custom DNS', before: 'Router address', after: '1.1.1.1' });
  const off = lanDiffs(lan(), lan({ dhcp: false, leasetime: '1h' }));
  assert.deepEqual(off, [
    { label: 'DHCP server', before: 'Enabled', after: 'Disabled' },
    { label: 'DHCP pool', before: off[1]!.before, after: 'Off' }
  ]);
});

test('ifaceActionGate: never restart the management interface; confirm before stopping one that may carry it', () => {
  assert.equal(ifaceActionGate('yes', 'restart', false), 'blocked');
  assert.equal(ifaceActionGate('yes', 'restart', true), 'blocked');
  assert.equal(ifaceActionGate('unknown', 'restart', false), 'go');
  assert.equal(ifaceActionGate('yes', 'down', false), 'confirm');
  assert.equal(ifaceActionGate('unknown', 'down', false), 'confirm');
  assert.equal(ifaceActionGate('yes', 'down', true), 'go');
  assert.equal(ifaceActionGate('no', 'down', false), 'go');
  assert.equal(ifaceActionGate('yes', 'up', false), 'go');
});

test('poolFromCfg reads the saved pool as last octets', () => {
  const p = poolFromCfg(lan());
  assert.equal(p.fromOctet, '100');
  assert.equal(p.toOctet, '249');
  assert.equal(p.poolBlock, '192.168.1.');
  assert.equal(p.prefix, '192.168.1.');
  assert.equal(p.poolCrossesBlock, false);
  assert.equal(poolFromCfg(lan({ ipaddr: 'bad' })).toOctet, '249');
});

test('LAN_LUCI covers every tab', () => {
  for (const t of ['ip-dhcp', 'interfaces', 'active-leases', 'dns-local-names', 'ports-routes'] as const) assert.ok(LAN_LUCI[t].rows.length > 0);
  assert.equal(LAN_LUCI.interfaces.maxWidth, 'none');
});

test('lanPreflight: lockout warnings, foreign edits and the change list', async () => {
  const deps = {
    assessLanRisk: () => ({ hasRisk: true, warnings: ['address changes'] }),
    getExternalConflictWarning: async (configs: string[]) => `pending ${configs.join('+')}`
  };
  const res = await lanPreflight(lan(), lan({ ipaddr: '10.0.0.1' }), deps as never);
  assert.deepEqual(res.warnings, ['address changes', 'pending network+dhcp']);
  assert.equal(res.diffs[0]!.label, 'Router address');
  const quiet = await lanPreflight(lan(), lan(), {
    assessLanRisk: () => ({ hasRisk: false, warnings: [] }),
    getExternalConflictWarning: async () => null
  } as never);
  assert.deepEqual(quiet, { warnings: [], diffs: [] });
});

test('fetchLanPage: only the LAN read is required; the rest fall back to empty', async () => {
  const fail = async () => {
    throw new Error('ubus');
  };
  const d = await fetchLanPage({
    loadLan: async () => lan(),
    loadDnsAndRecords: fail,
    loadActiveLeases: fail,
    loadRoutesAndVlans: fail,
    loadInterfaces: fail
  } as never);
  assert.deepEqual(d, { lan: lan(), dns: null, domains: [], cnames: [], leases: [], routes: [], ifaces: [] });
  await assert.rejects(
    fetchLanPage({
      loadLan: fail,
      loadDnsAndRecords: fail,
      loadActiveLeases: fail,
      loadRoutesAndVlans: fail,
      loadInterfaces: fail
    } as never)
  );
});

test('HW-117: Start and Restart wait until the interface is up, Stop until it is down', () => {
  const connecting = { up: false, pending: true };
  const between = { up: false, pending: false }; // a Wi-Fi uplink right after "up"
  const up = { up: true, pending: false };
  for (const action of ['up', 'restart'] as const)
    assert.deepEqual(
      [connecting, between, up, undefined].map((s) => ifaceSettled(action, s)),
      [false, false, true, false]
    );
  assert.deepEqual(
    [up, connecting, between, undefined].map((s) => ifaceSettled('down', s)),
    [false, false, true, true]
  );
});

test('HW-119: Custom DHCP DNS takes IPv4 addresses only, in the form and before anything is written', async () => {
  for (const bad of ['dns.example', '1.2.3', '300.1.1.1', '1.1.1.1, x', 'fd00::53']) {
    assert.match(lanFormProblem(lan({ dhcpDnsOption: bad }), pool), /is not an IPv4 address/, bad);
    const router = createMockRouter({ uci: { network: {}, dhcp: {} } });
    try {
      await assert.rejects(saveLan(lan({ dhcpDnsOption: bad })), /is not an IPv4 address/);
      assert.ok(!router.calls.some((c) => c.object === 'uci' && c.method !== 'get'), 'nothing written');
    } finally {
      router.restore();
    }
  }
  for (const good of ['', '1.1.1.1', '192.168.1.53,9.9.9.9']) assert.equal(lanFormProblem(lan({ dhcpDnsOption: good }), pool), '');
  assert.equal(lanFormProblem(lan({ dhcp: false, dhcpDnsOption: 'x' }), pool), '', 'not written while DHCP is off');
});
