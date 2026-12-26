import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  login, logout, restoreSession, getSession, call, callBatch,
  uciSet, uciDelete, uciApply, uciRevert, findExternalUciChanges, firewallApply, UbusError
} from '../src/lib/ubus';
import { confirmState, startRollbackConfirm, keepChanges, revertChanges } from '../src/lib/confirm';
import {
  registerUnsavedGuard, hasUnsavedChanges, guardNavigation, unsavedPrompt,
  discardAndProceed, saveAndProceed
} from '../src/lib/unsaved';
import { probeCapabilities, hasUbusMethod } from '../src/lib/capabilities';
import { session, reloginRequired, externalUciConfigs } from '../src/lib/stores';
import { mockCall } from '../src/lib/mockUbus';

/** A `uci get` reply from the demo mock. */
type UciGetReply = { values: Record<string, Record<string, unknown>> };

test('ubus.ts handles admin vs read-only login, expired sessions vs real ACL denials, retries, and UCI staging rollback', async () => {
  const router = createMockRouter({
    handlers: {
      'session.login': (p) => {
        if (p.username === 'viewer') {
          return {
            ubus_rpc_session: 'deadbeef000000000000000000000002',
            timeout: 1800,
            expires: 1800,
            acls: { 'access-group': { 'flux-readonly': ['read'] } },
            data: { username: 'viewer' }
          };
        }
        return {
          ubus_rpc_session: 'deadbeef000000000000000000000001',
          timeout: 1800,
          expires: 1800,
          acls: { 'access-group': { flux: ['read', 'write'] } },
          data: { username: 'root' }
        };
      }
    }
  });

  try {
    // Read-only login detection
    await login('viewer', 'pass');
    assert.equal(get(session).readOnly, true);
    assert.equal(get(session).username, 'viewer');

    // Admin login detection
    await login('root', 'admin');
    assert.equal(get(session).readOnly, false);
    assert.equal(getSession(), 'deadbeef000000000000000000000001');

    // Real ACL denial (session.access succeeds -> keep session, throw original code 6)
    router.handlers['system.board'] = () => ubusError(6);
    await assert.rejects(() => call('system', 'board'), (e: unknown) => e instanceof UbusError && e.code === 6);
    assert.equal(get(reloginRequired), false);
    assert.notEqual(getSession(), '00000000000000000000000000000000');

    // Expired session (session.access fails -> clears session & sets reloginRequired)
    router.handlers['session.access'] = () => ubusError(6);
    await assert.rejects(() => call('system', 'board'), /session expired/);
    assert.equal(get(reloginRequired), true);
    assert.equal(getSession(), '00000000000000000000000000000000');

    delete router.handlers['session.access'];
    delete router.handlers['system.board'];
    await login('root', 'admin');

    // restoreSession clears bad token
    router.handlers['session.access'] = () => ubusError(6);
    assert.equal(await restoreSession(), null);
    assert.equal(getSession(), '00000000000000000000000000000000');
    delete router.handlers['session.access'];
    await login('root', 'admin');

    // Idempotent read retries once on transient error (-1), whereas mutator uci.set does NOT retry
    let getTries = 0;
    router.handlers['uci.get'] = () => (++getTries === 1 ? ubusError(-1) : { values: {} });
    await call('uci', 'get', { config: 'system' });
    assert.equal(getTries, 2);
    delete router.handlers['uci.get'];

    let setTries = 0;
    router.handlers['uci.set'] = () => { setTries++; return ubusError(-1); };
    await assert.rejects(() => call('uci', 'set', { config: 'system', section: 'ntp', values: { enabled: '0' } }));
    assert.equal(setTries, 1);
    delete router.handlers['uci.set'];

    // Stage failure reverts previously staged configs; optional delete (NOT_FOUND=4) does NOT revert
    await uciSet('dhcp', 'lan', { start: '50' });
    await uciDelete('dhcp', 'lan', 'missing_opt'); // optional -> ignored on 404/NOT_FOUND, keeps transaction alive
    router.handlers['uci.set'] = () => ubusError(2);
    await assert.rejects(() => uciSet('network', 'lan', { ipaddr: 'bad' }));
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'revert' && c.params.config === 'dhcp'));
    delete router.handlers['uci.set'];

    // Concurrent external LuCI edits detected without counting Flux's own staged configs
    router.uci.firewall = { lan: { '.type': 'zone' } };
    await uciSet('dhcp', 'lan', { start: '60' });
    router.handlers['uci.changes'] = () => ({
      changes: {
        dhcp: [['set', 'lan', 'start', '60']],
        firewall: [['set', 'lan', 'input', 'DROP']]
      }
    });
    const ext = await findExternalUciChanges();
    assert.deepEqual(Object.keys(ext), ['firewall']);
    assert.deepEqual(get(externalUciConfigs), ['firewall']);
    delete router.handlers['uci.changes'];
    // S-26: Flux's own staged dhcp edit must go through the rollback apply, never a plain apply.
    await assert.rejects(() => uciApply(), /dhcp/);
    await uciRevert();

    // callBatch correlates out-of-order IDs and captures per-item errors
    const batchRes = await callBatch([
      { object: 'system', method: 'board' },
      { object: 'uci', method: 'get', params: { config: 'missing_cfg' } }
    ]);
    assert.equal(batchRes[0].ok, true);
    assert.equal(batchRes[1].ok, false);

    // firewallApply surfaces firewall reload failure clearly even after uciApply succeeded
    router.execHandlers.unshift({
      match: (c) => c === '/etc/init.d/firewall',
      reply: () => ubusError(1)
    });
    await uciSet('firewall', 'lan', { input: 'ACCEPT' });
    await assert.rejects(() => firewallApply(), /firewall service did not reload/);

    await logout();
    assert.equal(get(session).username, null);
  } finally {
    router.restore();
  }
});

test('confirm.ts & unsaved.ts manage rollback timers, unreachable keep attempts, and dirty-guard navigation', async () => {
  const router = createMockRouter();
  try {
    let kept = 0, reverted = 0;
    startRollbackConfirm('LAN change', { timeout: 30, onKeep: () => kept++, onRevert: () => reverted++ });
    assert.equal(get(confirmState).lifecycle, 'applied-pending-confirm');

    // Keep fails probe -> stays pending with reachable: false and does NOT call uciConfirm
    router.handlers['session.access'] = () => ubusError(-1);
    await keepChanges();
    assert.equal(kept, 0);
    assert.equal(get(confirmState).reachable, false);
    assert.equal(get(confirmState).active, true);

    // Probe succeeds -> confirms and fires onKeep
    delete router.handlers['session.access'];
    await keepChanges();
    assert.equal(kept, 1);
    assert.equal(get(confirmState).lifecycle, 'confirmed');
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'confirm'));

    // Cross-IP confirmation URL generation & explicit rollback also reverts restored staged edits
    startRollbackConfirm('Move IP', { timeout: 60, newIp: '192.168.50.1', configs: ['network'], onRevert: () => reverted++ });
    assert.match(get(confirmState).newUrl || '', /^https:\/\/192\.168\.50\.1\/flux\/\?confirm=1/);
    const beforeRevertIdx = router.calls.length;
    await revertChanges();
    assert.equal(reverted, 1);
    assert.equal(get(confirmState).lifecycle, 'rolled-back');
    assert.ok(router.calls.slice(beforeRevertIdx).some((c) => c.object === 'uci' && c.method === 'rollback'));
    assert.ok(router.calls.slice(beforeRevertIdx).some((c) => c.object === 'uci' && c.method === 'revert' && c.params?.config === 'network'));

    // Unsaved guard workflow: clean -> immediate; dirty -> prompt -> save fails -> stays blocked; save succeeds -> proceeds; discard -> resets
    let dirty = false, discarded = 0, proceeded = 0, allowSave = false;
    const unreg = registerUnsavedGuard({
      label: 'LAN Settings',
      isDirty: () => dirty,
      save: async () => allowSave,
      discard: () => { dirty = false; discarded++; }
    });
    try {
      guardNavigation(() => proceeded++);
      assert.equal(proceeded, 1);
      assert.equal(hasUnsavedChanges(), false);

      dirty = true;
      assert.equal(hasUnsavedChanges(), true);
      guardNavigation(() => proceeded++);
      assert.equal(proceeded, 1);
      assert.equal(get(unsavedPrompt).open, true);

      await saveAndProceed(); // allowSave is false -> blocks navigation
      assert.equal(proceeded, 1);

      guardNavigation(() => proceeded++);
      allowSave = true;
      await saveAndProceed();
      assert.equal(proceeded, 2);

      guardNavigation(() => proceeded++);
      discardAndProceed();
      assert.equal(discarded, 1);
      assert.equal(proceeded, 3);
    } finally {
      unreg();
    }
  } finally {
    router.restore();
  }
});

test('capabilities.ts & mockUbus.ts detect absent subsystems and simulate native OpenWrt 25.12 RPCs cleanly', async () => {
  const router = createMockRouter({
    objects: { system: { board: {} }, 'hostapd.phy0-ap0': { get_clients: {}, del_client: {} } },
    stats: { '/usr/bin/apk': { type: 'file' }, '/bin/ping': { type: 'file' } }
  });
  try {
    const caps = await probeCapabilities();
    assert.equal(caps.pm, 'apk');
    assert.equal(caps.hasHostapd, true);
    assert.equal(caps.hasMwan3, false);
    assert.equal(caps.bins.ping, true);
    assert.equal(caps.bins.wg, false);
    assert.equal(hasUbusMethod(caps, 'hostapd.phy0-ap0', 'del_client'), true);
    assert.equal(hasUbusMethod(caps, 'rpc-sys', 'factory'), false);
  } finally {
    router.restore();
  }

  // Verify mockUbus demo handlers end-to-end (board, flux bandwidth nft file, monotonic anonymous UCI adds, empty apply guard)
  const board = mockCall('system', 'board', {}) as { release: { version?: string } };
  assert.equal(board.release.version, '25.12.6');

  assert.throws(() => mockCall('uci', 'apply', {}), /NO_DATA/);
  const r1 = mockCall('uci', 'add', { config: 'firewall', type: 'rule', values: { name: 'Parental: Kid' } }) as { section: string };
  const r2 = mockCall('uci', 'add', { config: 'firewall', type: 'rule', values: { name: 'Parental: Kid (part 2)' } }) as { section: string };
  assert.notEqual(r1.section, r2.section);

  mockCall('uci', 'add', { config: 'flux', type: 'bw_limit', name: 'bw_1', values: { mac: 'AA:BB:CC:DD:EE:01', down_mbps: '10' } });
  mockCall('uci', 'add', { config: 'firewall', type: 'include', name: 'flux_fw', values: { type: 'script', path: '/usr/share/flux/fw-include.sh', fw4_compatible: '1', enabled: '1' } });
  mockCall('uci', 'apply', {});
  assert.equal((mockCall('uci', 'get', { config: 'flux' }) as UciGetReply).values.bw_1?.down_mbps, '10');
  assert.equal((mockCall('uci', 'get', { config: 'firewall' }) as UciGetReply).values.flux_fw?.path, '/usr/share/flux/fw-include.sh');
});

test('Keep never confirms before the post-apply settle time and needs consecutive successful probes', async () => {
  const { setVerifiedConfirmTiming } = await import('../src/lib/confirm');
  const router = createMockRouter(); // (zeroes the timing for speed; set it after)
  setVerifiedConfirmTiming({ settleMs: 300, intervalMs: 80, requiredOk: 2 });
  try {
    if (get(confirmState).active) await revertChanges(); // a window left by an earlier test
    await new Promise((r) => setTimeout(r, 20));
    const mark = router.calls.length;
    const t0 = Date.now();
    startRollbackConfirm('VLAN mode', { timeout: 50 });
    await keepChanges(); // pressed immediately after apply
    const calls = router.calls.slice(mark);
    const confirm = calls.findIndex((c) => c.object === 'uci' && c.method === 'confirm');
    assert.ok(confirm >= 0);
    assert.ok(Date.now() - t0 >= 300, 'waited for services to settle before confirming');
    const probes = calls.slice(0, confirm).filter((c) => c.object === 'session' && c.method === 'access');
    assert.ok(probes.length >= 2, 'two reachability probes before confirm');

    // A probe failing after the settle keeps the window open (no confirm).
    startRollbackConfirm('VLAN mode', { timeout: 50 });
    let n = 0;
    // Every probe after the first fails: on a stalled PC the 1 s background probe could use up a single failure.
    router.handlers['session.access'] = () => (++n >= 2 ? ubusError(-1) : {});
    const before = router.calls.length;
    await keepChanges();
    assert.equal(router.calls.slice(before).some((c) => c.object === 'uci' && c.method === 'confirm'), false);
    assert.equal(get(confirmState).reachable, false);
    delete router.handlers['session.access'];
    await revertChanges();
  } finally {
    setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, requiredOk: 2 });
    router.restore();
  }
});

test('a rollback-apply refused because another change awaits Keep/Revert explains itself and drops our staging', async () => {
  const { uciApplyRollback, uciSet, getStagedConfigs } = await import('../src/lib/ubus');
  const { failText } = await import('../src/lib/toast');
  // Hardware (25.12.6): a second session's `uci apply {rollback:true}` returns UBUS_STATUS_PERMISSION_DENIED (6).
  const r = createMockRouter({ uci: { firewall: { x: { '.type': 'rule', name: 'a' } } }, handlers: { 'uci.apply': () => ubusError(6) } });
  try {
    await uciSet('firewall', 'x', { enabled: '0' });
    let err: unknown = null;
    try { await uciApplyRollback(120); } catch (e) { err = e; }
    assert.match(failText('Could not update rule', err), /^Could not update rule: The router is still waiting for an earlier change/);
    assert.deepEqual(getStagedConfigs(), [], 'our staged edit is discarded, never applied later by accident');
  } finally {
    r.restore();
  }
  assert.equal(failText('Could not save', null), 'Could not save');
});
