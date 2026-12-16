// Firewall page split out in U-R5q: checks before any write; rule, zone and forwarding changes go through
// the rollback confirm with risk warnings; failures show the router's reason.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { FwRule, FwZone } from '../src/lib/firewall';
import {
  draftFromRule,
  movedRuleIds,
  newRuleDraft,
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
