// Regression tests for the Tier B audit fixes (session race, rollback/confirm safety,
// revert scoping, staging scope, fail-closed external-change checks, DHCP pool, SSH/HTTPS).
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  call, uciSet, uciApplyRollback, findExternalUciChanges, getLastAppliedConfigs, getStagedConfigs, createUbusClient,
  ROLLBACK_MARGIN_S, routerRollbackTimeout, UbusError, setSession, defaultUbusClient
} from '../src/lib/ubus';
import { confirmState, startRollbackConfirm, keepChanges, revertChanges } from '../src/lib/confirm';
import { session, reloginRequired } from '../src/lib/stores';
import { getExternalConflictWarning } from '../src/lib/uciTx';
import { saveSsh, setHttpsRedirect, countAuthorizedKeys } from '../src/lib/system';
import {
  dhcpPoolToOctets, dhcpOctetsToStartLimit, dhcpPoolBlock, dhcpPoolPrefix, formatDhcpPoolRange
} from '../src/lib/validate';

const NULL = '00000000000000000000000000000000';
const accessCalls = (router: ReturnType<typeof createMockRouter>) =>
  router.calls.filter((c) => c.object === 'session' && c.method === 'access').length;

// ---------------------------------------------------------------- H3: session expiry race
test('H3: several requests in flight at session expiry show the re-login modal once, never the Login screen', async () => {
  const router = createMockRouter({
    handlers: {
      'system.board': () => ubusError(6),
      'system.info': () => ubusError(6),
      'network.interface.dump': () => ubusError(6),
      'session.access': () => ubusError(6)
    }
  });
  session.set({ username: 'root', readOnly: false });
  reloginRequired.set(false);
  try {
    const results = await Promise.allSettled([
      call('system', 'board'),
      call('system', 'info'),
      call('network.interface', 'dump')
    ]);
    for (const r of results) {
      assert.equal(r.status, 'rejected');
      assert.match(String((r as PromiseRejectedResult).reason?.message), /session expired/i);
    }
    assert.equal(get(session).username, 'root', 'Shell must stay mounted so unsaved edits survive');
    assert.equal(get(reloginRequired), true);
    assert.equal(accessCalls(router), 1, 'concurrent denials share one session probe');
  } finally {
    reloginRequired.set(false);
    router.restore();
  }
});

test('H3: concurrent real ACL denials keep the session and probe once', async () => {
  const router = createMockRouter({
    handlers: { 'system.board': () => ubusError(6), 'system.info': () => ubusError(6) }
  });
  session.set({ username: 'root', readOnly: false });
  reloginRequired.set(false);
  try {
    const results = await Promise.allSettled([call('system', 'board'), call('system', 'info')]);
    for (const r of results) assert.equal((r as PromiseRejectedResult).reason?.code, 6);
    assert.equal(get(reloginRequired), false);
    assert.equal(get(session).username, 'root');
    assert.notEqual(router.calls.length, 0);
    assert.equal(accessCalls(router), 1);
  } finally {
    router.restore();
  }
});

test('H3: a late denial after the session was cleared is reported as expired, not as a bare ACL error', async () => {
  const router = createMockRouter({ handlers: { 'session.access': () => ubusError(6), 'system.board': () => ubusError(6) } });
  session.set({ username: 'root', readOnly: false });
  try {
    await assert.rejects(() => call('system', 'board'), /session expired/i);
    setSession(NULL);
    reloginRequired.set(true);
    // A request that was already in flight comes back denied after the session is gone.
    await assert.rejects(() => call('system', 'board'), /session expired/i);
  } finally {
    reloginRequired.set(false);
    router.restore();
  }
});

// ---------------------------------------------------------------- H4: timers and Keep
test('H4: router rollback timer is longer than the UI countdown (local and remote clients)', async () => {
  const router = createMockRouter({ uci: { network: { lan: { '.type': 'interface' } } } });
  try {
    assert.equal(routerRollbackTimeout(90), 90 + ROLLBACK_MARGIN_S);
    await uciSet('network', 'lan', { ipaddr: '10.0.0.1' });
    await uciApplyRollback(120);
    const apply = router.calls.filter((c) => c.object === 'uci' && c.method === 'apply').at(-1)!;
    assert.deepEqual(apply.params, { rollback: true, timeout: 120 + ROLLBACK_MARGIN_S });
  } finally {
    router.restore();
  }
});

test('H4: Keep reports success only after the router confirms, and runs onKeep once', async () => {
  const router = createMockRouter();
  let kept = 0, reverted = 0;
  try {
    startRollbackConfirm('t', { timeout: 60, onKeep: () => kept++, onRevert: () => reverted++ });
    await keepChanges();
    assert.equal(get(confirmState).lifecycle, 'confirmed');
    assert.equal(kept, 1);
    assert.equal(reverted, 0);
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'confirm'));
  } finally {
    router.restore();
  }
});

test('H4: Keep after the router already rolled back (confirm NOT_FOUND) is NOT reported as success', async () => {
  const router = createMockRouter({ handlers: { 'uci.confirm': () => ubusError(4) } });
  let kept = 0, reverted = 0;
  try {
    startRollbackConfirm('t', { timeout: 60, configs: ['network'], onKeep: () => kept++, onRevert: () => reverted++ });
    await keepChanges();
    assert.equal(kept, 0, 'onKeep must not run');
    assert.equal(reverted, 1, 'screen reloads the router state instead');
    assert.equal(get(confirmState).lifecycle, 'rolled-back');
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'revert' && c.params?.config === 'network'));
  } finally {
    router.restore();
  }
});

test('H4: a failed confirm request neither runs onKeep nor stops the countdown', async () => {
  const router = createMockRouter({ handlers: { 'uci.confirm': () => ubusError(7) } });
  let kept = 0;
  try {
    startRollbackConfirm('t', { timeout: 60, onKeep: () => kept++ });
    await keepChanges();
    assert.equal(kept, 0);
    const st = get(confirmState);
    assert.equal(st.active, true, 'countdown keeps running so the user can retry Keep');
    assert.equal(st.lifecycle, 'applied-pending-confirm');
    assert.equal(st.probing, false);
    // Retry succeeds once the router answers.
    router.handlers['uci.confirm'] = () => ({});
    await keepChanges();
    assert.equal(kept, 1);
    assert.equal(get(confirmState).lifecycle, 'confirmed');
  } finally {
    await revertChanges().catch(() => {});
    router.restore();
  }
});

test('H4: countdown follows the wall clock, so a throttled tab cannot show time the router no longer has', async () => {
  mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const router = createMockRouter();
  try {
    startRollbackConfirm('t', { timeout: 60, configs: ['network'] });
    // The tab was frozen: one timer tick fires after 61s of real time.
    mock.timers.tick(61_000);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(get(confirmState).lifecycle, 'rolled-back');
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'rollback'));
  } finally {
    mock.timers.reset();
    router.restore();
  }
});

// ---------------------------------------------------------------- H5: revert scope
test('H5: rollback without explicit configs reverts only what this flow applied, not LuCI\'s staged edits', async () => {
  const router = createMockRouter({ uci: { network: { lan: { '.type': 'interface' } } } });
  try {
    await uciSet('network', 'lan', { ipaddr: '10.0.0.1' });
    await uciApplyRollback(60);
    assert.deepEqual(getLastAppliedConfigs(), ['network']);
    startRollbackConfirm('t', { timeout: 60 }); // note: no `configs`

    // What rpcd shows after `uci rollback`: this flow's edits re-staged, plus an unrelated
    // edit LuCI had staged.
    router.stagedChanges.network = [['set', 'lan', 'ipaddr', '10.0.0.1']];
    router.stagedChanges.wireless = [['set', 'radio0', 'channel', '36']];
    router.stagedChanges.firewall = [['set', 'cfg1', 'target', 'ACCEPT']];

    await revertChanges();
    assert.equal(router.stagedChanges.network, undefined, 'own edits cleared');
    assert.ok(router.stagedChanges.wireless, 'LuCI wireless edit preserved');
    assert.ok(router.stagedChanges.firewall, 'LuCI firewall edit preserved');
  } finally {
    router.restore();
  }
});

// ---------------------------------------------------------------- staging scope
test('stage failure inside one flow reverts every config of that flow', async () => {
  const router = createMockRouter({
    handlers: { 'uci.set': (p) => { if (p.config === 'dhcp') return ubusError(2); return {}; } }
  });
  try {
    await uciSet('network', 'lan', { ipaddr: '10.0.0.1' });
    await assert.rejects(() => uciSet('dhcp', 'lan', { start: '100' }));
    const reverted = router.calls.filter((c) => c.object === 'uci' && c.method === 'revert').map((c) => c.params.config);
    assert.ok(reverted.includes('network') && reverted.includes('dhcp'));
  } finally {
    router.restore();
  }
});

test('stage failure does not revert an unrelated flow left pending earlier (ChangesBar case)', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const router = createMockRouter({
    handlers: { 'uci.set': (p) => { if (p.config === 'firewall') return ubusError(2); return {}; } }
  });
  try {
    await uciSet('network', 'lan', { ipaddr: '10.0.0.1' }); // left pending for review
    mock.timers.tick(60_000);                                  // a minute later, another screen
    await assert.rejects(() => uciSet('firewall', 'cfg1', { target: 'DROP' }));
    const reverted = router.calls.filter((c) => c.object === 'uci' && c.method === 'revert').map((c) => c.params.config);
    assert.deepEqual(reverted, ['firewall'], 'only the failing flow is reverted');
    assert.ok(getStagedConfigs().includes('network'), 'earlier pending edit is still tracked as staged');
    assert.ok(!getStagedConfigs().includes('firewall'));
  } finally {
    mock.timers.reset();
    router.restore();
  }
});

test('apply timeout on a rollback apply explains that the outcome is unknown', async () => {
  const router = createMockRouter({
    handlers: { 'uci.apply': () => { throw Object.assign(new Error('timeout'), { code: 7 }); } }
  });
  try {
    await uciSet('network', 'lan', { ipaddr: '10.0.0.1' });
    await assert.rejects(
      () => uciApplyRollback(60),
      (e: any) => e instanceof UbusError && /unclear whether the change was applied/.test(e.message) && /80 seconds/.test(e.message)
    );
  } finally {
    router.restore();
  }
});

// ---------------------------------------------------------------- external change checks fail closed
test('findExternalUciChanges throws when `uci changes` is unreadable, and the warning helper fails closed', async () => {
  const router = createMockRouter({ handlers: { 'uci.changes': () => ubusError(7) } });
  try {
    await assert.rejects(() => findExternalUciChanges(['network']));
    const w = await getExternalConflictWarning(['network']);
    assert.match(w ?? '', /could not check/i);
    const remote = defaultUbusClient;
    await assert.rejects(() => remote.findExternalUciChanges(['network']));
  } finally {
    router.restore();
  }
});

test('findExternalUciChanges still reports LuCI edits when readable', async () => {
  const router = createMockRouter({ changes: { wireless: [['set', 'radio0', 'channel', '1']] } });
  try {
    const ext = await findExternalUciChanges(['wireless', 'network']);
    assert.deepEqual(Object.keys(ext), ['wireless']);
    assert.match((await getExternalConflictWarning(['wireless'])) ?? '', /uncommitted change/);
  } finally {
    router.restore();
  }
});

// ---------------------------------------------------------------- SSH and HTTPS redirect
test('saveSsh refuses to turn off password login without a key and writes keys before changing config', async () => {
  const router = createMockRouter({
    uci: { dropbear: { '@dropbear[0]': { '.type': 'dropbear', Port: '22', PasswordAuth: 'on', RootPasswordAuth: 'on' } } }
  });
  const base = { id: '@dropbear[0]', installed: true, port: '22', passwordAuth: true, rootPasswordAuth: true, keys: '' };
  try {
    assert.equal(countAuthorizedKeys('# comment\n\nssh-ed25519 AAAA x\n'), 1);
    await assert.rejects(() => saveSsh({ ...base, passwordAuth: false }), /locked out/i);
    await assert.rejects(() => saveSsh({ ...base, rootPasswordAuth: false, keys: '# only a comment\n' }), /locked out/i);
    assert.equal(router.calls.some((c) => c.object === 'uci'), false, 'nothing staged when refused');

    await saveSsh({ ...base, passwordAuth: false, keys: 'ssh-ed25519 AAAA me\n' });
    const idxWrite = router.calls.findIndex((c) => c.object === 'file' && c.method === 'write');
    const idxApply = router.calls.findIndex((c) => c.object === 'uci' && c.method === 'apply');
    assert.ok(idxWrite >= 0 && idxApply > idxWrite, 'authorized_keys written before the config is applied');
  } finally {
    router.restore();
  }
});

test('saveSsh aborts without touching dropbear config when the key file cannot be written', async () => {
  const router = createMockRouter({
    uci: { dropbear: { '@dropbear[0]': { '.type': 'dropbear', Port: '22' } } },
    handlers: { 'file.write': () => ubusError(6) }
  });
  try {
    await assert.rejects(
      () => saveSsh({ id: '@dropbear[0]', installed: true, port: '2222', passwordAuth: false, rootPasswordAuth: true, keys: 'ssh-ed25519 AAAA me\n' }),
      /SSH settings were not changed/
    );
    assert.equal(router.calls.some((c) => c.object === 'uci' && c.method === 'set'), false);
  } finally {
    router.restore();
  }
});

test('setHttpsRedirect(on) needs an HTTPS page and an HTTPS listener, and applies with a rollback window', async () => {
  const router = createMockRouter({
    uci: { uhttpd: { main: { '.type': 'uhttpd', redirect_https: '0' } } }
  });
  const loc = (globalThis as any).location;
  try {
    // No HTTPS listener configured.
    await assert.rejects(() => setHttpsRedirect(true), /HTTPS is not set up/);
    router.uci.uhttpd.main.listen_https = ['0.0.0.0:443'];

    // Plain-HTTP page.
    (globalThis as any).location = { ...loc, protocol: 'http:' };
    await assert.rejects(() => setHttpsRedirect(true), /https:\/\/ first/);
    assert.equal(router.calls.some((c) => c.object === 'uci' && c.method === 'set'), false);

    (globalThis as any).location = { ...loc, protocol: 'https:' };
    await setHttpsRedirect(true);
    const apply = router.calls.filter((c) => c.object === 'uci' && c.method === 'apply').at(-1)!;
    assert.equal(apply.params.rollback, true);

    // Turning it off is always allowed and needs no rollback window.
    (globalThis as any).location = { ...loc, protocol: 'http:' };
    await setHttpsRedirect(false);
    assert.equal(router.calls.filter((c) => c.object === 'uci' && c.method === 'apply').at(-1)!.params.rollback, false);
  } finally {
    (globalThis as any).location = loc;
    router.restore();
  }
});

// ---------------------------------------------------------------- DHCP pool on non-/24 LANs
test('DHCP pool on a /16 LAN keeps its real block and survives a display/save round trip', () => {
  // 10.0.0.1/16 with start=300 limit=50 is 10.0.1.44 - 10.0.1.93.
  assert.equal(formatDhcpPoolRange('10.0.0.1', '255.255.0.0', '300', '50'), '10.0.1.44 – 10.0.1.93');
  const o = dhcpPoolToOctets('10.0.0.1', '255.255.0.0', '300', '50')!;
  assert.equal(o.prefix, '10.0.1.');
  assert.equal(o.fromOctet, '44');
  assert.equal(o.toOctet, '93');
  assert.equal(dhcpPoolBlock('300'), 1);
  assert.equal(dhcpPoolPrefix('10.0.0.1', '255.255.0.0', 1), '10.0.1.');

  const back = dhcpOctetsToStartLimit('10.0.0.1', '255.255.0.0', o.fromOctet, o.toOctet, o.prefix);
  assert.deepEqual(back.ok && { start: back.start, limit: back.limit }, { start: '300', limit: '50' });
});

test('DHCP pool: /24 behaviour is unchanged, /23 uses the right block, 0 is not shown as the default', () => {
  const o24 = dhcpPoolToOctets('192.168.1.1', '255.255.255.0', '100', '150')!;
  assert.equal(o24.prefix, '192.168.1.');
  assert.equal(o24.fromOctet, '100');
  assert.equal(o24.toOctet, '249');
  const b24 = dhcpOctetsToStartLimit('192.168.1.1', '255.255.255.0', '50', '200');
  assert.deepEqual(b24.ok && { start: b24.start, limit: b24.limit }, { start: '50', limit: '151' });

  // 192.168.1.1/23: network is 192.168.0.0, so start=100 is 192.168.0.100 (not 192.168.1.100).
  assert.equal(dhcpPoolToOctets('192.168.1.1', '255.255.254.0', '100', '50')!.prefix, '192.168.0.');
  // The same From/To typed against the pool's own block keeps start at 100.
  const r = dhcpOctetsToStartLimit('192.168.1.1', '255.255.254.0', '100', '149', '192.168.0.');
  assert.deepEqual(r.ok && { start: r.start, limit: r.limit }, { start: '100', limit: '50' });

  // An explicit 0 is clamped to 1, not silently replaced by the defaults.
  assert.equal(dhcpPoolToOctets('192.168.1.1', '255.255.255.0', '0', '10')!.fromOctet, '1');
  assert.equal(dhcpPoolToOctets('192.168.1.1', '255.255.255.0', '', '')!.fromOctet, '100');
});

test('createUbusClient exposes lastAppliedConfigs for remote rollbacks', () => {
  const c = createUbusClient({ targetIp: '192.168.1.2' });
  assert.deepEqual(c.lastAppliedConfigs?.(), []);
});
