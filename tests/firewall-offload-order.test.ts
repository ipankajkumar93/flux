// Firewall page: what offloading takes from other features (FW-05, FW-06), rules without effect (FW-07), names and "Any".
import test from 'node:test';
import assert from 'node:assert/strict';
import { addRule, loadRules, type FwRule } from '../src/lib/firewall';
import { decidedBy, newRuleDraft, ruleDraftProblem } from '../src/lib/firewallView';
import { hardwareNotUsed, loadOffloadFacts, offloadConflicts, type OffloadFacts } from '../src/lib/offload';
import { dhcpOctetsToStartLimit } from '../src/lib/validate';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const rule = (over: Partial<FwRule> = {}): FwRule => ({
  id: 'r',
  name: 'r',
  src: 'lan',
  dest: 'wan',
  proto: 'tcp',
  destPort: '80',
  target: 'DROP',
  enabled: true,
  srcMac: '',
  srcIp: '',
  srcPort: '',
  ...over
});
const NONE: OffloadFacts = { sqm: false, limits: false, usage: false, vpn: false, live: 'off' };

test('offloading names only what is on, and hardware-only effects only for hardware', () => {
  const soft = { flowOffload: true, hwOffload: false };
  const hard = { flowOffload: true, hwOffload: true };
  const all = { ...NONE, sqm: true, limits: true, usage: true, vpn: true };
  assert.deepEqual(offloadConflicts(hard, NONE), []);
  assert.deepEqual(offloadConflicts({ flowOffload: false, hwOffload: true }, all), [], 'the main switch is off');
  assert.deepEqual(offloadConflicts(hard, null), [], 'not read yet');
  assert.match(offloadConflicts(soft, all).join('|'), /^SQM [^|]*\|Device speed limits [^|]*$/);
  assert.match(offloadConflicts(hard, all).join('|'), /SQM.*\|Device speed limits.*\|Usage History.*\|A VPN/);
  assert.equal(hardwareNotUsed(hard, { ...NONE, live: 'software' }), true);
  assert.equal(hardwareNotUsed(soft, { ...NONE, live: 'software' }), false);
  assert.equal(hardwareNotUsed(hard, { ...NONE, live: null }), false, 'an older helper says nothing');
});

test('the facts come from the router; a missing package or a refused question counts as not there', async () => {
  const router = createMockRouter({
    uci: {
      sqm: { q: { '.type': 'queue', enabled: '1' } },
      flux: { l: { '.type': 'bw_limit', enabled: '1' } },
      network: { office: { '.type': 'interface', proto: 'wireguard' } }
    },
    handlers: {
      'service.list': () => ({ nlbwmon: { instances: { instance1: { running: true } } } }),
      'flux.monitor.capabilities': () => ({ tools: {}, config: {}, offload: 'software' })
    }
  });
  try {
    assert.deepEqual(await loadOffloadFacts(), { sqm: true, limits: true, usage: true, vpn: true, live: 'software' });
  } finally {
    router.restore();
  }
  const refused = createMockRouter({
    uci: {
      flux: { l: { '.type': 'bw_limit', enabled: '0' } },
      network: { v: { '.type': 'interface', proto: 'wireguard', disabled: '1' } }
    },
    handlers: { 'service.list': () => ubusError(6), 'flux.monitor.capabilities': () => ubusError(4) }
  });
  try {
    assert.deepEqual(await loadOffloadFacts(), { ...NONE, live: null });
  } finally {
    refused.restore();
  }
});

test('a rule has no effect only when one above really covers all of it', () => {
  const later = rule({ id: 'b', target: 'ACCEPT', srcIp: '10.0.0.5' });
  const by = (first: Partial<FwRule>, second: Partial<FwRule> = {}) =>
    decidedBy([rule({ id: 'a', ...first }), { ...later, ...second }], 1)?.id;
  assert.equal(by({}), 'a');
  assert.equal(by({ proto: 'all', destPort: '' }), 'a');
  assert.equal(by({ destPort: '1-1024' }), 'a');
  assert.equal(by({ proto: 'tcp udp', src: '*' }), 'a');
  assert.equal(by({ srcIp: '10.0.0.4 10.0.0.5' }), 'a');
  for (const [what, first, second] of [
    ['off', { enabled: false }],
    ['the later one is off', {}, { enabled: false }],
    ['another port', { destPort: '81' }],
    ['a part of the ports', {}, { destPort: '80 443' }],
    ['the later one has every port', {}, { destPort: '' }],
    ['another protocol', { proto: 'udp' }],
    ['one of two protocols', {}, { proto: 'tcp udp' }],
    ['the later one has every protocol', { destPort: '' }, { proto: 'all', destPort: '' }],
    ['another zone', { dest: 'guest' }],
    ['traffic to the router', { dest: '*' }, { dest: '' }],
    ['another address', { srcIp: '10.0.0.4' }],
    ['a condition of LuCI', { more: ['ipset'] }]
  ] as [string, Partial<FwRule>, Partial<FwRule>?][])
    assert.equal(by(first, second), undefined, what);
  assert.equal(decidedBy([later], 0), undefined);
});

test('a second rule with the same name is refused; the rule itself may keep it', () => {
  const draft = { ...newRuleDraft([]), name: ' Block TV ' };
  assert.match(ruleDraftProblem(draft, ['Allow SSH', 'Block TV']), /already a rule called "Block TV"/);
  assert.equal(ruleDraftProblem(draft, ['Allow SSH']), '');
});

test('HW-123: "Any" is written as every protocol, with ports as TCP and UDP; unknown options are named', async () => {
  const router = createMockRouter({
    uci: {
      firewall: {
        ping: { '.type': 'rule', name: 'ping', src: 'wan', proto: 'icmp', icmp_type: 'echo-request', family: 'ipv4' }
      }
    }
  });
  try {
    assert.deepEqual((await loadRules())[0]!.more, ['icmp_type', 'family']);
    await addRule(rule({ proto: 'all', destPort: '' }));
    await addRule(rule({ proto: 'all', destPort: '80' }));
    const added = router.calls
      .filter((c) => c.method === 'add')
      .map((c) => (c.params?.values as { proto?: unknown }).proto);
    assert.deepEqual(added, ['all', ['tcp', 'udp']]);
  } finally {
    router.restore();
  }
});

test("a DHCP pool with nothing but the router's own address is refused", () => {
  const pool = (from: number, to: number) => dhcpOctetsToStartLimit('192.168.1.1', '255.255.255.0', from, to);
  assert.match((pool(1, 1) as { error: string }).error, /only 192\.168\.1\.1, the router's own address/);
  assert.equal(pool(1, 2).ok, true);
  assert.equal(pool(9, 9).ok, true);
});
