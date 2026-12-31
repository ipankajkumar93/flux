// Firewall page split out in U-R5q: checks before any write; rule, zone and forwarding changes go through
// the rollback confirm with risk warnings; failures show the router's reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { FwRule, FwZone } from '../src/lib/firewall';
import { orderLockout, ruleLockout, zoneLockout } from '../src/lib/firewallLockout';
import {
  draftFromRule,
  movedRuleIds,
  newRuleDraft,
  removeForwardMessage,
  removeRuleMessage,
  ruleDraftProblem,
  ruleSourceText,
  zoneDirty
} from '../src/lib/firewallView';
import {
  addForwardRun,
  applyDefaultsRun,
  applyZoneRun,
  moveRuleRun,
  removeRuleRun,
  saveRuleDraftRun,
  toggleRuleRun,
  type FirewallDeps
} from '../src/lib/firewallRun';
import { createMockRouter } from './helpers/mockRouter';

const zone = (name: string, networks: string[]): FwZone => ({
  id: name,
  name,
  input: 'ACCEPT',
  output: 'ACCEPT',
  forward: 'REJECT',
  masq: false,
  networks
});
const rule = (id: string, over: Partial<FwRule> = {}): FwRule => ({
  id,
  name: `R ${id}`,
  src: 'wan',
  dest: '',
  proto: 'tcp',
  destPort: '22',
  target: 'ACCEPT',
  enabled: true,
  srcMac: '',
  srcIp: '',
  srcPort: '',
  ...over
});

function fake(over: Partial<Record<keyof FirewallDeps, unknown>> = {}) {
  const calls: string[] = [];
  const toasts: string[] = [];
  const confirms: { label: string; opts: { warnings?: string[]; onKeep?: () => void; onRevert?: () => void } }[] = [];
  const rec =
    (n: string) =>
    async (...a: unknown[]) =>
      void calls.push(`${n}:${JSON.stringify(a)}`);
  const deps = {
    zoneLockout: async () => null,
    ruleLockout: async () => null,
    orderLockout: async () => null,
    saveZone: rec('zone'),
    saveDefaults: rec('defaults'),
    addForwarding: rec('addfwd'),
    deleteForwarding: rec('delfwd'),
    addRule: rec('add'),
    saveRule: rec('save'),
    deleteRule: rec('delete'),
    reorderRules: rec('order'),
    startRollbackConfirm: (label: string, opts: (typeof confirms)[0]['opts']) => {
      calls.push('confirm');
      confirms.push({ label, opts });
    },
    toast: (m: string, k?: string) => void toasts.push(`${k}:${m}`),
    ...over
  };
  return { deps: deps as unknown as FirewallDeps, calls, toasts, confirms };
}

test('rule draft checks: name, ports, source address, MAC', () => {
  const d = draftFromRule(rule('a'));
  assert.equal(ruleDraftProblem(d), '');
  assert.equal(ruleDraftProblem({ ...d, name: ' ' }), 'Give the rule a name');
  assert.match(ruleDraftProblem({ ...d, destPort: '80 70000' }), /^Ports are numbers/);
  assert.match(ruleDraftProblem({ ...d, srcPort: 'x' }), /^Ports are numbers/);
  assert.equal(ruleDraftProblem({ ...d, srcIp: '10.0.0.0/8, fd00::/8' }), '');
  assert.match(ruleDraftProblem({ ...d, srcIp: '10.0.0.0/33' }), /^Source address/);
  assert.match(ruleDraftProblem({ ...d, srcMac: 'zz' }), /^MAC address/);
});

test('new rule goes from the first zone to the WAN zone', () => {
  assert.deepEqual(
    [newRuleDraft([zone('lan', ['lan']), zone('ext', ['wan', 'wan6'])])].map((d) => [d.src, d.dest]),
    [['lan', 'ext']]
  );
  assert.equal(newRuleDraft([zone('a', []), zone('b', [])]).dest, 'b');
  assert.equal(newRuleDraft([]).src, 'lan');
});

test('saving a rule: write, close the editor, reload, then confirm with the risk warnings', async () => {
  const f = fake();
  const order: string[] = [];
  const ok = await saveRuleDraftRun(
    draftFromRule(rule('a')),
    'cfg1',
    ['Opens SSH to the internet'],
    () => order.push('closed'),
    async () => void order.push('reload'),
    f.deps
  );
  assert.equal(ok, true);
  assert.match(f.calls[0]!, /^save:.*"id":"cfg1"/);
  assert.deepEqual(order, ['closed', 'reload']);
  assert.equal(f.confirms[0]!.label, 'Firewall rule "R a"');
  assert.deepEqual(f.confirms[0]!.opts.warnings, ['Opens SSH to the internet']);
  await saveRuleDraftRun(
    draftFromRule(rule('b', { name: '' })),
    null,
    [],
    () => {},
    async () => {},
    f.deps
  );
  assert.match(f.calls.at(-2)!, /^add:/);
  assert.equal(f.confirms[1]!.label, 'Firewall rule "Traffic rule"');
});

test('a failed write: reason shown, editor stays open, no confirm', async () => {
  const f = fake({
    addRule: async () => {
      throw new Error('Permission denied');
    }
  });
  let closed = false;
  const ok = await saveRuleDraftRun(
    draftFromRule(rule('a')),
    null,
    [],
    () => (closed = true),
    async () => {},
    f.deps
  );
  assert.equal(ok, false);
  assert.equal(closed, false);
  assert.deepEqual(f.toasts, ['error:Could not save the rule: Permission denied']);
  assert.equal(f.confirms.length, 0);
});

test('toggle passes the risk of the new state; remove and reorder confirm after reload', async () => {
  const f = fake();
  await toggleRuleRun(rule('a', { enabled: false }), async () => {}, f.deps);
  assert.match(f.calls[0]!, /"enabled":true/);
  assert.ok(Array.isArray(f.confirms[0]!.opts.warnings));
  let closed = 0;
  await removeRuleRun(
    rule('b'),
    () => closed++,
    async () => {},
    f.deps
  );
  assert.equal(closed, 1);
  assert.equal(f.confirms[1]!.label, 'Removed rule "R b"');
  const rules = [rule('a'), rule('b'), rule('c')];
  assert.equal(await moveRuleRun(rules, 0, -1, async () => {}, f.deps), false);
  await moveRuleRun(rules, 1, 1, async () => {}, f.deps);
  assert.equal(f.calls.at(-2), 'order:[["a","c","b"]]');
  assert.equal(f.confirms.at(-1)!.label, 'Traffic rule order');
});

test('zones, forwarding, defaults', async () => {
  const f = fake();
  let kept = 0;
  let reloads = 0;
  await applyZoneRun(
    zone('lan', ['lan']),
    () => kept++,
    async () => void reloads++,
    f.deps
  );
  f.confirms[0]!.opts.onKeep!();
  f.confirms[0]!.opts.onRevert!();
  assert.deepEqual([kept, reloads], [1, 1]);
  assert.equal(await addForwardRun('lan', 'lan', async () => {}, f.deps), false);
  assert.equal(f.toasts.at(-1), 'error:Source and destination zone must differ');
  await addForwardRun('lan', 'wan', async () => {}, f.deps);
  assert.equal(f.confirms.at(-1)!.label, 'Zone forwarding lan → wan');
  await applyDefaultsRun({ id: 'd', synFlood: true, dropInvalid: true, flowOffload: false, hwOffload: false }, f.deps);
  assert.equal(f.toasts.at(-1), 'undefined:Firewall performance & hardening updated');
});

test('display helpers', () => {
  assert.equal(zoneDirty(zone('a', []), undefined), false);
  assert.equal(zoneDirty({ ...zone('a', []), masq: true }, zone('a', [])), true);
  assert.equal(movedRuleIds([rule('a')], 0, 1), null);
  assert.equal(ruleSourceText(rule('a')), '');
  assert.equal(ruleSourceText(rule('a', { srcIp: '10.0.0.1', srcPort: '1024' })), 'from 10.0.0.1 :1024');
  assert.match(removeRuleMessage(rule('a')), /allowed will fall back/);
  assert.match(removeRuleMessage(rule('a', { target: 'DROP', name: '' })), /^Delete "Unnamed"\? Traffic it blocked/);
});

test('HW-110: a zone policy that shuts this browser out is refused before anything is written', async () => {
  const f = fake({ zoneLockout: async () => 'Not applied: you are connected through "lan".' });
  assert.equal(await applyZoneRun({ ...zone('lan', ['lan']), input: 'REJECT' }, () => {}, async () => {}, f.deps), false);
  assert.deepEqual(f.calls, [], 'nothing written, no countdown');
  assert.match(f.toasts[0]!, /Not applied/);
  assert.match(removeForwardMessage({ id: 'f', src: 'lan', dest: 'wan' }), /"lan".*"wan".*lose the internet/);
});

test('HW-110: which zone and which rules count', async () => {
  const rules = {
    page: { '.type': 'rule', src: 'lan', proto: 'tcp', dest_port: '22 443', target: 'ACCEPT' }
  };
  const router = (more: Record<string, unknown> = {}) =>
    createMockRouter({
      uci: {
        network: {
          lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
          guest: { '.type': 'interface', proto: 'static', ipaddr: '192.168.9.1', netmask: '255.255.255.0' }
        },
        firewall: {
          lan: { '.type': 'zone', name: 'lan', network: ['lan'], input: 'ACCEPT' },
          guest: { '.type': 'zone', name: 'guest', network: ['guest'], input: 'ACCEPT' },
          ...more
        }
      },
      handlers: {
        'network.interface.dump': () => ({
          interface: [
            { interface: 'lan', up: true, 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] },
            { interface: 'guest', up: true, 'ipv4-address': [{ address: '192.168.9.1', mask: 24 }] }
          ]
        })
      }
    });
  const ask = async (name: string, more?: Record<string, unknown>, hostname = '192.168.1.1', input = 'REJECT') => {
    const r = router(more);
    try {
      return await zoneLockout({ ...zone(name, [name]), input } as FwZone, undefined, {
        hostname,
        port: '',
        protocol: 'https:'
      });
    } finally {
      r.restore();
    }
  };
  assert.match((await ask('lan')) ?? '', /connected through "lan".*TCP port 443/);
  assert.match((await ask('lan', {}, '192.168.1.1', 'DROP')) ?? '', /Not applied/);
  assert.equal(await ask('lan', {}, '192.168.1.1', 'ACCEPT'), null);
  assert.equal(await ask('guest'), null, 'another network may be closed');
  assert.match((await ask('lan', {}, 'router.lan')) ?? '', /Not applied/, 'opened by name');
  assert.equal(await ask('guest', {}, 'router.lan'), null);
  assert.equal(await ask('lan', rules), null, 'a rule lets the page through');
  for (const bad of [{ enabled: '0' }, { src_ip: '192.168.1.9' }, { dest_port: '22' }, { proto: 'udp' }, { family: 'ipv6' }, { dest: 'wan' }])
    assert.match((await ask('lan', { page: { ...rules.page, ...bad } })) ?? '', /Not applied/, JSON.stringify(bad));
  const blocked = { no: { '.type': 'rule', src: 'lan', proto: 'tcp', target: 'DROP' }, ...rules };
  assert.match((await ask('lan', blocked)) ?? '', /Not applied/, 'an earlier rule blocks it');
});

test('HW-110: adding, toggling or removing a rule that shuts out the management zone is refused', async () => {
  const f = fake({ ruleLockout: async () => 'Not applied: you are connected through "lan".' });
  assert.equal(await saveRuleDraftRun(rule('new', { src: 'lan', dest: '', target: 'DROP', destPort: '443' }), null, [], () => {}, async () => {}, f.deps), false);
  assert.equal(await toggleRuleRun(rule('r1', { enabled: false, src: 'lan', dest: '', target: 'DROP', destPort: '443' }), async () => {}, f.deps), false);
  assert.equal(await removeRuleRun(rule('allow'), () => {}, async () => {}, f.deps), false);
  assert.deepEqual(f.calls, [], 'nothing written on rule lockout');

  const mkRouter = (input: string, more: Record<string, unknown> = {}) =>
    createMockRouter({
      uci: {
        network: {
          lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
          guest: { '.type': 'interface', proto: 'static', ipaddr: '192.168.9.1', netmask: '255.255.255.0' }
        },
        firewall: {
          lan: { '.type': 'zone', name: 'lan', network: ['lan'], input },
          guest: { '.type': 'zone', name: 'guest', network: ['guest'], input: 'ACCEPT' },
          ...more
        }
      },
      handlers: {
        'network.interface.dump': () => ({
          interface: [
            { interface: 'lan', up: true, 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] },
            { interface: 'guest', up: true, 'ipv4-address': [{ address: '192.168.9.1', mask: 24 }] }
          ]
        })
      }
    });
  const at = { hostname: '192.168.1.1', port: '', protocol: 'https:' };

  // Zone input ACCEPT: plain DROP on lan/443 (or *) refused; narrowed / guest / port 23 / disabled allowed.
  let r = mkRouter('ACCEPT');
  try {
    assert.match((await ruleLockout(rule('b', { src: 'lan', dest: '', destPort: '443', target: 'DROP' }), null, undefined, at)) ?? '', /Not applied/);
    assert.match((await ruleLockout(rule('b', { src: '*', dest: '', destPort: '', target: 'REJECT' }), null, undefined, at)) ?? '', /Not applied/);
    assert.equal(await ruleLockout(rule('b', { src: 'lan', dest: '', destPort: '443', target: 'DROP', srcIp: '192.168.1.99' }), null, undefined, at), null);
    assert.equal(await ruleLockout(rule('b', { src: 'guest', dest: '', destPort: '443', target: 'DROP' }), null, undefined, at), null);
    assert.equal(await ruleLockout(rule('b', { src: 'lan', dest: '', destPort: '23', target: 'DROP' }), null, undefined, at), null);
    assert.equal(await ruleLockout(rule('b', { src: 'lan', dest: '', destPort: '443', target: 'DROP', enabled: false }), null, undefined, at), null);
  } finally {
    r.restore();
  }

  // Zone input REJECT with sole ACCEPT rule: deleting or disabling it refused.
  r = mkRouter('REJECT', { allow_ui: { '.type': 'rule', '.index': 2, src: 'lan', proto: 'tcp', dest_port: '443', target: 'ACCEPT', enabled: '1' } });
  try {
    assert.match((await ruleLockout(null, 'allow_ui', undefined, at)) ?? '', /Not applied/);
    assert.match((await ruleLockout(rule('allow_ui', { src: 'lan', dest: '', destPort: '443', target: 'ACCEPT', enabled: false }), 'allow_ui', undefined, at)) ?? '', /Not applied/);
    assert.equal(await ruleLockout(rule('allow_ui', { src: 'lan', dest: '', destPort: '443', target: 'ACCEPT', enabled: true }), 'allow_ui', undefined, at), null);
  } finally {
    r.restore();
  }
});

test('HW-110: what a rule really does decides: order, any zone, own traffic of the router, options the form does not show', async () => {
  const at = { hostname: '192.168.1.1', port: '', protocol: 'https:' };
  const page = { '.type': 'rule', src: 'lan', proto: 'tcp', dest_port: '443', target: 'ACCEPT' };
  const block = { '.type': 'rule', src: 'lan', target: 'DROP' };
  const withRules = async <T>(input: string, rules: Record<string, Record<string, unknown>>, run: () => Promise<T>) => {
    const firewall: Record<string, Record<string, unknown>> = {
      lan: { '.type': 'zone', '.index': 0, name: 'lan', network: ['lan'], input }
    };
    Object.entries(rules).forEach(([id, s], i) => (firewall[id] = { '.index': i + 1, ...s }));
    const r = createMockRouter({
      uci: { network: { lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' } }, firewall },
      handlers: {
        'network.interface.dump': () => ({
          interface: [{ interface: 'lan', up: true, 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] }]
        })
      }
    });
    try {
      return await run();
    } finally {
      r.restore();
    }
  };
  const drop = rule('d', { src: 'lan', proto: 'all', destPort: '', target: 'DROP' });
  const order = (rules: Record<string, Record<string, unknown>>, ids: string[]) =>
    withRules('ACCEPT', rules, () => orderLockout(ids, undefined, at));

  assert.match((await order({ page, block }, ['block', 'page'])) ?? '', /Not applied/, 'the block moves above the rule');
  assert.equal(await order({ page, block: { ...block, src: 'guest' } }, ['block', 'page']), null);
  assert.equal(await order({ block, page }, ['page', 'block']), null, 'the way out is never refused');

  // A rule without a source is about what the router itself sends (fw4): neither a block nor a help here.
  const own = { own: { '.type': 'rule', proto: 'tcp', dest_port: '443', target: 'REJECT' } };
  assert.match((await withRules('ACCEPT', own, () => ruleLockout(drop, null, undefined, at))) ?? '', /Not applied/);
  assert.equal(await withRules('ACCEPT', {}, () => ruleLockout({ ...drop, src: '' }, null, undefined, at)), null);

  // Rules of any zone come first in fw4, wherever they stand in the list.
  const all = { block, all: { ...page, src: '*' } };
  assert.match((await withRules('REJECT', all, () => ruleLockout(null, 'all', undefined, at))) ?? '', /Not applied/);

  // The whole main network as the source is everybody; a part of it is not.
  for (const [srcIp, refused] of [['192.168.1.0/24', true], ['192.168.0.0/16', true], ['192.168.1.0/28', false], ['10.0.0.0/8', false]] as const)
    assert.equal((await withRules('ACCEPT', {}, () => ruleLockout({ ...drop, srcIp }, null, undefined, at))) !== null, refused, srcIp);

  // A rule that only marks traffic decides nothing.
  const mark = { mark: { ...block, target: 'MARK', set_mark: '1' } };
  assert.match((await withRules('ACCEPT', mark, () => ruleLockout(drop, null, undefined, at))) ?? '', /Not applied/);

  // Options the form does not know stay in the stored rule: this one blocks at night only and may be switched on again.
  const night = { d: { ...block, enabled: '0', start_time: '22:00:00' } };
  assert.equal(await withRules('ACCEPT', night, () => ruleLockout(drop, 'd', undefined, at)), null);

  const f = fake({ orderLockout: async () => 'Not applied: x' });
  assert.equal(await moveRuleRun([rule('a'), rule('b')], 0, 1, async () => {}, f.deps), false);
  assert.deepEqual(f.calls, [], 'nothing written');
});
