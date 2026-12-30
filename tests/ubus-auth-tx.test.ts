import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  call, callBatch, listObjects, login, logout, restoreSession, setSession, getSession,
  uciSet, uciApply, findExternalUciChanges, UbusError
} from '../src/lib/ubus';
import {
  summarizeUciChanges, fetchPendingDiffs, getExternalConflictWarning,
  applyPendingChanges, discardPendingChanges
} from '../src/lib/uciTx';
import { confirmState, startRollbackConfirm, keepChanges, revertChanges } from '../src/lib/confirm';
import {
  registerUnsavedGuard, hasUnsavedChanges, guardNavigation,
  discardAndProceed, saveAndProceed, unsavedPrompt
} from '../src/lib/unsaved';
import { isSameSubnet, assessLanRisk, assessWirelessRisk, getAssociatedCountsByIfname } from '../src/lib/mgmtGuard';
import { probeCapabilities, hasUbusMethod } from '../src/lib/capabilities';
import { session, reloginRequired, stagedCount, externalUciConfigs } from '../src/lib/stores';

test('login detects admin vs flux-readonly ACLs and logout clears session cleanly', async () => {
  const router = createMockRouter({
    handlers: {
      'session.login': (p) => {
        if (p.username === 'ro') {
          return {
            ubus_rpc_session: 'aaaa0000000000000000000000000002',
            timeout: 1800,
            expires: 1800,
            acls: { 'access-group': { 'flux-readonly': ['read'] } },
            data: { username: 'ro' }
          };
        }
        return {
          ubus_rpc_session: 'bbbb0000000000000000000000000001',
          timeout: 1800,
          expires: 1800,
          acls: { 'access-group': { flux: ['read', 'write'] } },
          data: { username: String(p.username) }
        };
      }
    }
  });
  try {
    await login('root', 'secret');
    assert.equal(getSession(), 'bbbb0000000000000000000000000001');
    assert.equal(get(session).username, 'root');
    assert.equal(get(session).readOnly, false);

    await login('ro', 'ro');
    assert.equal(getSession(), 'aaaa0000000000000000000000000002');
    assert.equal(get(session).readOnly, true);

    await logout();
    assert.equal(getSession(), '00000000000000000000000000000000');
    assert.equal(get(session).username, null);
  } finally {
    router.restore();
  }
});

test('restoreSession handles valid tokens, expired tokens, and ubus-level readonly fallback', async () => {
  const router = createMockRouter({
    handlers: {
      'session.get': () => ({
        values: { username: 'viewer' },
        acls: { ubus: { uci: ['get', 'changes'] } }
      })
    }
  });
  try {
    setSession('cccc0000000000000000000000000003');
    const u = await restoreSession();
    assert.equal(u, 'viewer');
    assert.equal(get(session).readOnly, true);

    router.handlers['session.access'] = () => ubusError(6);
    const expired = await restoreSession();
    assert.equal(expired, null);
    assert.equal(getSession(), '00000000000000000000000000000000');
  } finally {
    router.restore();
  }
});

test('session expiry triggers reloginRequired while genuine ACL denial preserves active session', async () => {
  const router = createMockRouter();
  try {
    await login('root', 'secret');
    reloginRequired.set(false);

    // Genuine ACL denial: target returns 6, session.access still succeeds.
    router.handlers['file.exec'] = () => ubusError(6);
    await assert.rejects(() => call('file', 'exec', { command: '/bin/sh' }), (e: unknown) => e instanceof UbusError && e.code === 6);
    assert.equal(get(reloginRequired), false);

    // Expired session: target returns 6 AND session.access fails.
    router.handlers['session.access'] = () => ubusError(6);
    await assert.rejects(() => call('file', 'exec', { command: '/etc/init.d/cron' }), /session expired/i);
    assert.equal(get(reloginRequired), true);
  } finally {
    reloginRequired.set(false);
    router.restore();
  }
});

test('callBatch preserves order and isolates per-call UbusError without failing batch', async () => {
  const router = createMockRouter({
    uci: { system: { '@system[0]': { '.type': 'system', hostname: 'flux-box' } } }
  });
  try {
    const res = await callBatch([
      { object: 'uci', method: 'get', params: { config: 'system' } },
      { object: 'uci', method: 'get', params: { config: 'missing_pkg' } }
    ]);
    assert.equal(res.length, 2);
    assert.equal(res[0].ok, true);
    assert.equal(res[1].ok, false);
    if (!res[1].ok) assert.equal(res[1].error.code, 4);
  } finally {
    router.restore();
  }
});

test('idempotent reads retry once on HTTP/timeout failure whereas writes do not retry', async () => {
  let getAttempts = 0;
  let setAttempts = 0;
  const router = createMockRouter({
    uci: { system: { '@system[0]': { '.type': 'system', hostname: 'flux-box' } } },
    handlers: {
      'uci.get': () => {
        getAttempts++;
        if (getAttempts === 1) throw new Error('transient');
        return { values: { '@system[0]': { hostname: 'flux-box' } } };
      },
      'uci.set': () => {
        setAttempts++;
        return ubusError(7);
      }
    }
  });
  try {
    // Throw at fetch level on first uci.get to test retry path
    const origFetch = globalThis.fetch;
    let fetchCount = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = String(init?.body ?? '');
      if (body.includes('"uci","get"') && fetchCount++ === 0) {
        return new Response('Bad Gateway', { status: 502 });
      }
      if (body.includes('"uci","set"')) {
        setAttempts++;
        return new Response('Gateway Timeout', { status: 504 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    getAttempts = 0;
    router.handlers['uci.get'] = () => ({ values: { '@system[0]': { hostname: 'flux-box' } } });
    const ok = await call<{ values: Record<string, { hostname?: string }> }>('uci', 'get', { config: 'system' });
    assert.equal(ok.values['@system[0]'].hostname, 'flux-box');
    assert.equal(fetchCount, 2);

    setAttempts = 0;
    await assert.rejects(() => call('uci', 'set', { config: 'system', section: '@system[0]', values: { hostname: 'x' } }));
    assert.equal(setAttempts, 1);
  } finally {
    router.restore();
  }
});

test('UCI staging reverts on apply error and detects concurrent external LuCI edits', async () => {
  const router = createMockRouter({
    uci: {
      system: { '@system[0]': { '.type': 'system', hostname: 'router' } },
      firewall: { cfg: { '.type': 'zone', name: 'lan' } }
    },
    changes: {
      firewall: [['set', 'cfg', 'input', 'DROP']]
    }
  });
  try {
    const ext = await findExternalUciChanges();
    assert.deepEqual(Object.keys(ext), ['firewall']);
    assert.deepEqual(get(externalUciConfigs), ['firewall']);

    const warn = await getExternalConflictWarning(['firewall', 'network']);
    assert.match(warn ?? '', /LuCI or another session has 1 uncommitted change/);

    // Stage system edit in Flux, then simulate apply failure -> auto-reverts only Flux-staged configs.
    // (LuCI's firewall change is discarded first: with it pending, a plain apply is refused, S-26.)
    router.handlers['uci.changes'] = () => ({ changes: { system: [['set', '@system[0]', 'hostname', 'flux-next']] } });
    await uciSet('system', '@system[0]', { hostname: 'flux-next' });
    assert.ok(get(stagedCount) >= 1);
    router.handlers['uci.apply'] = () => ubusError(9);
    await assert.rejects(() => uciApply());
    const reverted = router.calls.filter((c) => c.object === 'uci' && c.method === 'revert');
    assert.ok(reverted.some((c) => c.params.config === 'system'));
    assert.equal(get(stagedCount), 0);
  } finally {
    stagedCount.set(0);
    externalUciConfigs.set([]);
    router.restore();
  }
});

test('uciTx summarizes diffs with masked secrets and gates rollback by risky config', async () => {
  const router = createMockRouter();
  try {
    const diffs = summarizeUciChanges({
      wireless: [['set', 'default_radio0', 'key', 'SuperSecret1!'], ['add', 'wifinet9', 'wifi-iface']],
      system: [['remove', '@system[0]', 'hostname']]
    });
    assert.equal(diffs.length, 3);
    assert.equal(diffs[0].value, '••••••••');
    assert.match(diffs[1].summary, /Created wifi-iface "wifinet9"/);
    assert.match(diffs[2].summary, /Removed Router name/);

    // Non-risky -> uciApply (rollback: false)
    const nonRisky = await applyPendingChanges(diffs.filter((d) => d.config === 'system'));
    assert.equal(nonRisky.rollback, false);

    // Risky -> uciApplyRollback + confirm timer
    const risky = await applyPendingChanges(diffs);
    assert.equal(risky.rollback, true);
    assert.equal(get(confirmState).lifecycle, 'applied-pending-confirm');
    await revertChanges();
    assert.equal(get(confirmState).lifecycle, 'rolled-back');

    await uciSet('system', '@system[0]', { hostname: 'tmp' });
    const loaded = await fetchPendingDiffs();
    assert.equal(loaded.length, 1);
    await discardPendingChanges();
    assert.equal((await fetchPendingDiffs()).length, 0);
  } finally {
    await revertChanges().catch(() => {});
    router.restore();
  }
});

test('confirm lifecycle handles reachable confirmation, unreachable guard, and explicit revert', async () => {
  const router = createMockRouter();
  let kept = 0;
  let reverted = 0;
  try {
    startRollbackConfirm('LAN change', { timeout: 30, onKeep: () => kept++, onRevert: () => reverted++ });
    assert.equal(get(confirmState).active, true);
    assert.equal(get(confirmState).lifecycle, 'applied-pending-confirm');

    // Unreachable router must NOT confirm or close the banner
    router.handlers['session.access'] = () => ubusError(7);
    await keepChanges();
    assert.equal(get(confirmState).active, true);
    assert.equal(get(confirmState).reachable, false);
    assert.equal(kept, 0);

    // Reachable router confirms and calls uci.confirm
    router.handlers['session.access'] = () => ({ access: true });
    await keepChanges();
    assert.equal(get(confirmState).active, false);
    assert.equal(get(confirmState).lifecycle, 'confirmed');
    assert.equal(kept, 1);

    startRollbackConfirm('WAN change', { timeout: 30, onRevert: () => reverted++ });
    await revertChanges();
    assert.equal(get(confirmState).lifecycle, 'rolled-back');
    assert.equal(reverted, 1);
  } finally {
    await revertChanges().catch(() => {});
    router.restore();
  }
});

test('unsaved guard intercepts dirty navigation and respects save failure vs discard', async () => {
  let dirty = true;
  let discarded = false;
  let navigated = 0;
  let allowSave = false;

  const unreg = registerUnsavedGuard({
    label: 'Wi-Fi settings',
    isDirty: () => dirty,
    save: async () => allowSave,
    discard: () => { dirty = false; discarded = true; }
  });

  try {
    assert.equal(hasUnsavedChanges(), true);
    guardNavigation(() => navigated++);
    assert.equal(navigated, 0);
    assert.equal(get(unsavedPrompt).open, true);
    assert.deepEqual(get(unsavedPrompt).labels, ['Wi-Fi settings']);

    // Failed save cancels prompt without navigating
    await saveAndProceed();
    assert.equal(navigated, 0);
    assert.equal(get(unsavedPrompt).open, false);

    // Successful save proceeds
    allowSave = true;
    guardNavigation(() => navigated++);
    await saveAndProceed();
    assert.equal(navigated, 1);

    // Discard reverts and proceeds
    dirty = true;
    guardNavigation(() => navigated++);
    discardAndProceed();
    assert.equal(discarded, true);
    assert.equal(navigated, 2);
  } finally {
    unreg();
  }
});

test('mgmtGuard assesses LAN IP/subnet/DHCP risks and Wireless lockout risks', async () => {
  assert.equal(isSameSubnet('192.168.1.1', '255.255.255.0', '192.168.1.254'), true);
  assert.equal(isSameSubnet('192.168.1.1', '255.255.255.0', '192.168.2.1'), false);

  const lanRisk = assessLanRisk({
    prevIp: '192.168.1.1',
    prevMask: '255.255.255.0',
    nextIp: '10.0.0.1',
    nextMask: '255.255.255.0',
    prevDhcp: true,
    nextDhcp: false,
    browserHost: '192.168.1.1',
    protocol: 'https:'
  });
  assert.equal(lanRisk.hasRisk, true);
  assert.equal(lanRisk.newUrl, 'https://10.0.0.1/flux/');
  assert.equal(lanRisk.warnings.length, 3);

  const wifiRisk = assessWirelessRisk({
    bandLabel: '5 GHz',
    radioDisabled: false,
    prevRadioDisabled: false,
    ssids: [{ ssid: 'Home', network: 'lan', disabled: true, prevDisabled: false, connectedClients: 3 }]
  });
  assert.equal(wifiRisk.hasRisk, true);
  assert.match(wifiRisk.warnings[0], /3 device\(s\) connected/);

  const router = createMockRouter({
    handlers: {
      'network.wireless.status': () => ({
        radio0: { interfaces: [{ ifname: 'phy0-ap0' }] }
      }),
      'hostapd.phy0-ap0.get_clients': () => ({ clients: { 'AA:BB:CC:DD:EE:FF': {}, '11:22:33:44:55:66': {} } })
    }
  });
  try {
    const counts = await getAssociatedCountsByIfname();
    assert.equal(counts['phy0-ap0'], 2);
  } finally {
    router.restore();
  }
});

test('probeCapabilities detects OpenWrt 25.12+ apk and probes optional tools', async () => {
  // 25.12+ apk profile
  const r25 = createMockRouter({
    objects: { iwinfo: { scan: {} }, luci: { setPassword: {} }, 'flux.mesh': { status: {} }, 'hostapd.phy0-ap0': { get_clients: {} } },
    stats: { '/usr/bin/apk': { type: 'file' }, '/usr/bin/wg': { type: 'file' }, '/bin/ping': { type: 'file' } }
  });
  try {
    const caps = await probeCapabilities();
    assert.equal(caps.probed, true);
    assert.equal(caps.pm, 'apk');
    assert.equal(caps.hasIwinfo, true);
    assert.equal(caps.hasMesh, true);
    assert.equal(caps.hasHostapd, true);
    assert.equal(caps.bins.wg, true);
    assert.equal(caps.bins.etherwake, false);
    assert.equal(hasUbusMethod(caps, 'iwinfo', 'scan'), true);
    assert.equal(hasUbusMethod(caps, 'rpc-sys', 'factory'), false);
    assert.ok('iwinfo' in (await listObjects('iw*')));
  } finally {
    r25.restore();
  }

  // Non-apk profile returns pm: null while still probing optional tools
  const rMinimal = createMockRouter({
    stats: { '/usr/bin/etherwake': { type: 'file' } }
  });
  try {
    const caps = await probeCapabilities();
    assert.equal(caps.pm, null);
    assert.equal(caps.bins.etherwake, true);
  } finally {
    rMinimal.restore();
  }
});

test('HW-87: while a sign-in is needed nothing is sent but session calls; signing in resumes', async () => {
  let valid = true;
  const router = createMockRouter({
    uci: { system: { sys: { '.type': 'system', hostname: 'r' } } },
    handlers: {
      'session.login': () => {
        valid = true;
        return { ubus_rpc_session: 'cccc0000000000000000000000000003', data: { username: 'root' } };
      },
      'session.access': () => (valid ? { access: true } : ubusError(6)),
      'system.info': () => (valid ? { uptime: 1 } : ubusError(6))
    }
  });
  const expired = (e: unknown) => e instanceof UbusError && e.code !== -1 && /session expired/i.test(e.message);
  try {
    await login('root', 'secret');
    valid = false;
    await assert.rejects(() => call('system', 'info'), expired);
    assert.equal(get(reloginRequired), true);
    const sent = router.calls.length;
    await assert.rejects(() => call('system', 'info'), expired);
    await assert.rejects(() => call('uci', 'get', { config: 'system' }), expired);
    const batch = await callBatch([{ object: 'system', method: 'info' }, { object: 'uci', method: 'get' }]);
    assert.ok(batch.length === 2 && batch.every((r) => !r.ok && expired(r.error)), 'every call of a batch has its answer');
    assert.equal(router.calls.length, sent, 'nothing reached the router');
    // The check that keeps a network change asks for real: a local refusal must not stand for contact.
    await assert.rejects(() => call('session', 'access', {}, { retries: 0 }));
    assert.equal(router.calls.length, sent + 1);
    await login('root', 'secret');
    assert.deepEqual(await call('system', 'info'), { uptime: 1 });
  } finally {
    reloginRequired.set(false);
    setSession('00000000000000000000000000000000');
    router.restore();
  }
});
