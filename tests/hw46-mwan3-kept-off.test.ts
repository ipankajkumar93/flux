import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { installPackage, removePackage, MWAN3_CONFIG, MWAN3_INERT_CONFIG } from '../src/lib/software';
import { saveDualWan } from '../src/lib/dualwan';

const execs = (r: ReturnType<typeof createMockRouter>) =>
  r.calls.filter((c) => c.object === 'file' && c.method === 'exec').map((c) => `${String(c.params?.command)} ${((c.params?.params as string[]) ?? []).join(' ')}`.trim());

// Regression (HW-46, HIL 2026-12-23, VERIFIED 25.12.7 mwan3 2.12.0): mwan3 starts at install with a stock
// config for wan/wanb only; on R1 (uplink wwan) the router's own internet stopped at once ("Network
// unreachable"). Flux now keeps it stopped and off at boot until a Dual WAN setup is saved.
test('HW-46: installing mwan3 stops and disables it, and says so', async () => {
  const r = createMockRouter();
  try {
    const res = await installPackage('apk', 'mwan3');
    assert.equal(res.ok, true);
    const x = execs(r);
    assert.ok(x.includes('/etc/init.d/mwan3 stop') && x.includes('/etc/init.d/mwan3 disable'), x.join(' | '));
    assert.ok(x.indexOf('/etc/init.d/mwan3 stop') > x.findIndex((c) => c.startsWith('/usr/bin/apk add')));
    assert.equal(res.notice?.kind, 'info');
    assert.match(res.notice?.text ?? '', /kept off until you set up Dual WAN/);
    assert.equal((await installPackage('apk', 'nlbwmon')).notice, undefined, 'other packages untouched');
  } finally {
    r.restore();
  }
});

test('HW-46: a failed stop is reported as an error, not hidden', async () => {
  const r = createMockRouter({ execHandlers: [{ match: (c: string, a: string[]) => c === '/etc/init.d/mwan3' && a[0] === 'stop', reply: () => ({ code: 1, stdout: '', stderr: 'busy' }) }] });
  try {
    const res = await installPackage('apk', 'mwan3');
    assert.equal(res.notice?.kind, 'error');
    assert.match(res.notice?.text ?? '', /could not be kept off/);
  } finally {
    r.restore();
  }
});

test('HW-46: Dual WAN Off keeps mwan3 stopped and off; Failover enables and restarts it', async () => {
  const network = { wan: { '.type': 'interface', proto: 'dhcp', metric: '10' }, wanb: { '.type': 'interface', proto: 'dhcp', metric: '20' } };
  const off = createMockRouter({ uci: { network: structuredClone(network), mwan3: {} } });
  try {
    await saveDualWan('off', '', '');
    const x = execs(off).filter((c) => c.startsWith('/etc/init.d/mwan3'));
    assert.deepEqual(x, ['/etc/init.d/mwan3 stop', '/etc/init.d/mwan3 disable']);
  } finally {
    off.restore();
  }
  const on = createMockRouter({ uci: { network: structuredClone(network), mwan3: {} } });
  try {
    await saveDualWan('failover', 'wan', 'wanb');
    const x = execs(on).filter((c) => c.startsWith('/etc/init.d/mwan3'));
    assert.deepEqual(x, ['/etc/init.d/mwan3 enable', '/etc/init.d/mwan3 restart']);
  } finally {
    on.restore();
  }
  const acl = readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8');
  for (const a of ['stop', 'disable', 'enable', 'restart']) assert.ok(acl.includes(`"/etc/init.d/mwan3 ${a}": ["exec"]`), a);
});

// HW-46 (VERIFIED on R1): mwan3 ships an rpcd plugin, so apk restarts rpcd mid-install and the session
// ends before Flux can stop it. An inert /etc/config/mwan3 written first is kept by apk, so the install
// can never cut the internet; the signed-out result is reported as such, not as "Install failed".
test('HW-46: an inert mwan3 config is written before install, only when none exists', async () => {
  const fresh = createMockRouter();
  try {
    await installPackage('apk', 'mwan3');
    const w = fresh.calls.filter((c) => c.object === 'file' && c.method === 'write');
    assert.equal(w.length, 1);
    assert.equal(w[0]!.params?.path, MWAN3_CONFIG);
    assert.equal(w[0]!.params?.data, MWAN3_INERT_CONFIG);
    assert.doesNotMatch(MWAN3_INERT_CONFIG, /interface|member|policy|rule/);
    const iw = fresh.calls.findIndex((c) => c.object === 'file' && c.method === 'write');
    const ia = fresh.calls.findIndex((c) => c.object === 'file' && c.method === 'exec' && String(c.params?.command).endsWith('apk'));
    assert.ok(iw < ia, 'written before apk add');
  } finally {
    fresh.restore();
  }
  const kept = createMockRouter({ stats: { [MWAN3_CONFIG]: { type: 'file' } } });
  try {
    await installPackage('apk', 'mwan3');
    assert.equal(kept.calls.filter((c) => c.object === 'file' && c.method === 'write').length, 0, 'an existing config is never overwritten');
  } finally {
    kept.restore();
  }
});

test('HW-46: rpcd restarting mid-install is reported as signed out, not as a failed install', async () => {
  const r = createMockRouter({
    execHandlers: [{ match: (c: string, a: string[]) => c.endsWith('apk') && a[0] === 'add', reply: () => ubusError(6) }]
  });
  try {
    const res = await installPackage('apk', 'mwan3');
    assert.equal(res.signedOut, true);
    assert.equal(res.notice?.kind, 'info');
    assert.match(res.notice?.text ?? '', /signed you out.*Your internet is not affected/s);
  } finally {
    r.restore();
  }
});

// HW-46 (HIL R1): after the inert install Dual WAN already reads Off; Apply then had nothing to stage,
// `uci apply` answered 5 (no data) and saveDualWan threw "No pending configuration changes", so mwan3
// was never stopped and the screen only flashed an error.
test('HW-46: Off with nothing staged still stops and disables mwan3', async () => {
  const r = createMockRouter({ uci: { network: {}, mwan3: { globals: { '.type': 'globals', mmx_mask: '0x3F00' } } } });
  r.handlers['uci.apply'] = () => ubusError(5);
  try {
    assert.deepEqual(await saveDualWan('off', '', ''), []);
    assert.deepEqual(execs(r).filter((c) => c.startsWith('/etc/init.d/mwan3')), ['/etc/init.d/mwan3 stop', '/etc/init.d/mwan3 disable']);
  } finally {
    r.restore();
  }
});

test('HW-46: rpcd restarting during a removal is reported as signed out, not as a failed removal', async () => {
  const r = createMockRouter({
    execHandlers: [{ match: (c: string, a: string[]) => c.endsWith('apk') && a[0] === 'del', reply: () => ubusError(6) }]
  });
  try {
    const res = await removePackage('apk', 'mwan3');
    assert.equal(res.signedOut, true);
    assert.match(res.notice?.text ?? '', /while removing mwan3, which signed you out/);
  } finally {
    r.restore();
  }
});
