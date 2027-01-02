// Port Forwarding split out in U-R5x: form checks, preset naming, review diff, and rollback writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { PortFwd } from '../src/lib/firewall';
import {
  PF_PRESETS,
  newPfForm,
  pfFormFromRule,
  pfFormProblem,
  pfFormSnap,
  pfPayload,
  pfReviewDiffs,
  pfRiskyPortWarning,
  pfRuleSummary,
  withPreset
} from '../src/lib/portForwardView';
import { pfUpnpClash } from '../src/lib/portForwardView';
import { PF_ROLLBACK_SEC, removePfRun, savePfRun, togglePfRun, type PortForwardDeps } from '../src/lib/portForwardRun';

const clients = [{ ip: '192.168.1.20', name: 'nas' }];
const rule: PortFwd = {
  id: 'r1',
  name: 'Plex',
  proto: 'tcp',
  port: '32400',
  destPort: '32400',
  destIp: '192.168.1.20',
  srcIp: '',
  reflection: true,
  enabled: true
};

test('form checks', () => {
  const f = { ...newPfForm(), destIp: '192.168.1.20' };
  assert.equal(pfFormProblem({ ...f, destIp: '' }), 'Choose a device');
  assert.equal(pfFormProblem({ ...f, port: '70000' }), 'Enter a valid external port (1–65535 or a-b)');
  assert.equal(pfFormProblem({ ...f, destPort: 'x' }), 'Enter a valid internal port');
  assert.equal(pfFormProblem({ ...f, destIp: 'nas' }), 'Device address must be a valid IPv4 address');
  assert.equal(pfFormProblem({ ...f, srcIp: '203.0.113.0/24' }), '');
  assert.match(pfFormProblem({ ...f, srcIp: 'evil;rm' }), /^Source must be/);
  assert.equal(pfFormProblem(f), '');
});

test('presets fill the form; an edited preset is not saved under the preset name', () => {
  const mc = newPfForm();
  assert.deepEqual([mc.name, mc.port, mc.destPort, mc.proto], ['Minecraft', '25565', '25565', 'tcp']);
  const custom = withPreset({ ...mc, name: 'Mine' }, PF_PRESETS.at(-1)!);
  assert.equal(custom.name, 'Mine');
  assert.equal(pfPayload({ ...mc, destIp: '192.168.1.20', port: '18443' }).name, 'Port 18443');
  assert.equal(pfPayload({ ...mc, destIp: '192.168.1.20' }).name, 'Minecraft');
  assert.equal(pfPayload({ ...mc, preset: 'custom', name: ' ', destIp: '1.2.3.4', destPort: '' }).destPort, '25565');
  assert.equal(pfPayload({ ...mc, preset: 'custom', name: ' ' }).name, 'Service');
  assert.equal(pfFormSnap(mc), pfFormSnap({ ...mc, preset: 'ssh' }), 'the chip is not a setting');
  assert.equal(pfFormFromRule({ ...rule, destPort: '' }).destPort, '32400');
});

test('review diff and row summary', () => {
  const p = pfPayload({ ...pfFormFromRule(rule), port: '8080', srcIp: '203.0.113.9' });
  assert.deepEqual(pfReviewDiffs(rule, p, clients), [
    { label: 'Ports', before: '32400 (TCP)', after: '8080 → 32400 (TCP)' },
    { label: 'Allowed source', before: 'Anyone', after: '203.0.113.9' }
  ]);
  assert.deepEqual(pfReviewDiffs(rule, pfPayload(pfFormFromRule(rule)), clients), [
    { label: 'Rule', before: 'Plex', after: 'Plex' }
  ]);
  const added = pfReviewDiffs(null, pfPayload(pfFormFromRule(rule)), clients);
  assert.deepEqual(added[1], { label: 'Target device', before: '—', after: 'nas (192.168.1.20)' });
  assert.equal(pfRuleSummary({ ...rule, port: '80', proto: 'tcp udp', srcIp: '1.2.3.4' }, '', clients), 'wan:80 → nas:32400 · TCP/UDP · from 1.2.3.4');
});

test('FWD-07: risky ports warn with concrete consequence; harmless ports do not', () => {
  for (const p of ['22', '3389', '445', '80', '23', '20-25']) {
    const w = pfRiskyPortWarning({ ...pfPayload(pfFormFromRule(rule)), port: p });
    assert.ok(w, `expected warning for ${p}`);
    assert.match(w, /(anyone|internet|bots|guess)/i);
  }
  assert.equal(pfRiskyPortWarning({ ...pfPayload(pfFormFromRule(rule)), port: '25565' }), null);
  assert.equal(pfRiskyPortWarning({ ...pfPayload(pfFormFromRule(rule)), port: '443', srcIp: '203.0.113.9' }), null);
});

function fake(fail = false) {
  const log: string[] = [];
  const deps = {
    addPortForward: async (_p: unknown, _c: unknown, rb: boolean) => {
      log.push(`add:${rb}`);
      if (fail) throw new Error('uci');
    },
    savePortForward: async (p: PortFwd, _c: unknown, rb: boolean) => {
      log.push(`save:${p.id}:${p.enabled}:${rb}`);
      if (fail) throw new Error('uci');
    },
    deletePortForward: async (id: string, _c: unknown, rb: boolean) => void log.push(`delete:${id}:${rb}`),
    startRollbackConfirm: (label: string, o: { timeout: number; configs: string[] }) =>
      void log.push(`confirm:${label}:${o.timeout}:${o.configs.join()}`),
    toast: (m: string) => void log.push(`toast:${m}`)
  };
  return { deps: deps as unknown as PortForwardDeps, log };
}
const reload = (log: string[]) => async () => void log.push('reload');

test('writes always stage with rollback and confirm for 90 s', async () => {
  assert.equal(PF_ROLLBACK_SEC, 90);
  const a = fake();
  const payload = pfPayload(pfFormFromRule(rule));
  assert.equal(await savePfRun(payload, null, 'nas', () => a.log.push('closed'), reload(a.log), a.deps), true);
  assert.deepEqual(a.log, [
    'add:true',
    'toast:Opened access to nas — confirm to keep',
    'closed',
    'confirm:Port Forwarding rules:90:firewall',
    'reload'
  ]);
  const e = fake();
  await savePfRun(payload, { id: 'r1', enabled: false }, 'nas', () => {}, reload(e.log), e.deps);
  assert.equal(e.log[0], 'save:r1:false:true');
  const t = fake();
  assert.equal(await togglePfRun({ ...rule, enabled: false }, reload(t.log), t.deps), true);
  assert.deepEqual(t.log, [
    'save:r1:false:true',
    'toast:Access paused — confirm to keep',
    'confirm:Port Forwarding rules:90:firewall'
  ]);
  const d = fake();
  await removePfRun('r1', () => d.log.push('closed'), reload(d.log), d.deps);
  assert.deepEqual(d.log, [
    'delete:r1:true',
    'closed',
    'toast:Access removed — confirm to keep',
    'confirm:Remove Port Forward rule:90:firewall',
    'reload'
  ]);
});

test('a failed write keeps the form open and starts no confirm', async () => {
  const f = fake(true);
  let closed = false;
  assert.equal(
    await savePfRun(pfPayload(pfFormFromRule(rule)), null, 'nas', () => (closed = true), reload(f.log), f.deps),
    false
  );
  assert.equal(closed, false);
  assert.ok(!f.log.some((l) => l.startsWith('confirm')));
  assert.match(f.log.at(-1)!, /^toast:Could not save port forward/);
  const t = fake(true);
  assert.equal(await togglePfRun(rule, reload(t.log), t.deps), false);
});

test('pfUpnpClash: a port that a program has open through UPnP is named, by port, range and protocol', () => {
  const lease = { proto: 'TCP', extPort: '18196', intIp: '192.168.1.50' };
  const ask = (port: string, proto = 'tcp') =>
    pfUpnpClash([lease], { name: '', proto, port, destPort: port, destIp: '192.168.1.9', srcIp: '', reflection: true });
  assert.equal(ask('18196'), lease);
  assert.equal(ask('18000-18200', 'tcp udp'), lease);
  assert.equal(ask('18197'), null);
  assert.equal(ask('18196', 'udp'), null);
});
