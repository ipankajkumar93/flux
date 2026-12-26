// Regression tests for the fixes taken from the closed external audit PR (Dec 2026): ubus client
// reply matching, session-expiry race, Keep/rollback timing and scope, fail-closed pending-change
// checks, lockout-capable changes (Changes bar, SSH), DHCP pools on LANs wider than /24, and the
// page-load Retry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter, ensureBrowserShims, ubusError } from './helpers/mockRouter';
import {
  burstConfigs, callBatch, call, explainUnknownApply, findExternalUciChanges, matchBatchReply, setSession,
  uciApplyRollback, uciRollback, uciSet, ROLLBACK_MARGIN_S, ExternalChangesUnknownError, UbusError, type UbusClient
} from '../src/lib/ubus';
import { isAlreadyRolledBack, rollbackScope, secondsLeft } from '../src/lib/confirm';
import { reloginRequired, routerReachable, session } from '../src/lib/stores';
import { isCidr4, isIpv4, dhcpPoolBlock, dhcpPoolToOctets, dhcpOctetsToStartLimit } from '../src/lib/validate';
import { applyPendingChanges, getExternalConflictWarning, RISKY_CONFIGS } from '../src/lib/uciTx';
import { saveSsh, sshKeyCount, sshLockoutProblem } from '../src/lib/system';
import { isModuleLoadError } from '../src/lib/screenCache';

ensureBrowserShims();

/** Replace fetch with a raw responder for one test. */
/** The parsed JSON-RPC request: a batch is an array of calls. */
type RpcBody = Array<{ id?: unknown }>;

function rawFetch(respond: (body: RpcBody) => { status?: number; text: string }) {
  const prev = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    const r = respond(JSON.parse(String(init?.body ?? '{}')));
    return new Response(r.text, { status: r.status ?? 200 });
  }) as typeof fetch;
  return () => { globalThis.fetch = prev; };
}

const batchReply = (...a: Parameters<typeof matchBatchReply>) => matchBatchReply(...a) as { result?: unknown[] } | undefined;

test('batch replies match by id; a dropped reply is an error, never another call\'s data', async () => {
  assert.equal(batchReply([{ id: 2, result: [0, 'b'] }, { id: 1, result: [0, 'a'] }], 1, 0)?.result?.[1], 'a');
  assert.equal(batchReply([{ id: 9, result: [0, 'x'] }], 1, 0), undefined, 'positional fallback refused when the reply has an id');
  assert.equal(batchReply([{ result: [0, 'x'] }], 1, 0)?.result?.[1], 'x', 'id-less reply may match by position');

  const restore = rawFetch((body) => ({ text: JSON.stringify([{ jsonrpc: '2.0', id: body[1].id, result: [0, { v: 2 }] }]) }));
  try {
    const out = await callBatch([{ object: 'a', method: 'x' }, { object: 'b', method: 'y' }]);
    assert.equal(out[0].ok, false, 'first reply dropped');
    assert.deepEqual(out[1], { ok: true, data: { v: 2 } });
  } finally { restore(); }

  const restore2 = rawFetch(() => ({ text: JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) }));
  try {
    const out = await callBatch([{ object: 'a', method: 'x' }, { object: 'b', method: 'y' }]);
    assert.ok(out.every((r) => !r.ok), 'a whole-batch error fails every call');
  } finally { restore2(); }
});

test('a non-JSON 200 (captive portal) is reported as such and does not mark the router unreachable', async () => {
  routerReachable.set(true);
  const restore = rawFetch(() => ({ text: '<html>Sign in to the hotel Wi-Fi</html>' }));
  try {
    await assert.rejects(() => call('system', 'board', {}, { retries: 0 }), /non-JSON/);
    assert.equal(get(routerReachable), true);
  } finally { restore(); }
});

test('IPv4 octets with leading zeros are rejected', () => {
  for (const bad of ['192.168.01.1', '010.0.0.1', '10.0.0.00']) assert.equal(isIpv4(bad), false, bad);
  for (const ok of ['0.0.0.0', '10.0.0.1', '192.168.100.255']) assert.equal(isIpv4(ok), true, ok);
  assert.equal(isCidr4('10.0.01.0/24'), false);
});

test('concurrent denials at session expiry: one probe, one re-login dialog, Shell stays mounted', async () => {
  const router = createMockRouter();
  let probes = 0;
  router.handlers['system.board'] = () => ubusError(6);
  router.handlers['system.info'] = () => ubusError(6);
  router.handlers['session.access'] = () => { probes++; return ubusError(6); };
  try {
    setSession('a'.repeat(32));
    session.set({ username: 'root', readOnly: false });
    reloginRequired.set(false);
    const results = await Promise.allSettled([call('system', 'board', {}, { retries: 0 }), call('system', 'info', {}, { retries: 0 })]);
    assert.equal(probes, 1, 'one shared session access probe');
    for (const r of results) assert.match(String((r as PromiseRejectedResult).reason?.message), /session expired/i);
    assert.equal(get(reloginRequired), true);
    assert.equal(get(session).username, 'root', 'not bounced to the Login screen (unsaved edits survive)');
    // A request that lands after the session was cleared still reads as expired.
    await assert.rejects(() => call('system', 'board', {}, { retries: 0 }), /session expired/i);
  } finally {
    reloginRequired.set(false);
    setSession('b'.repeat(32));
    router.restore();
  }
});

test('Keep / rollback: wall-clock countdown, router margin, already-rolled-back codes, scope', async () => {
  assert.equal(secondsLeft(10_000, 0), 10);
  assert.equal(secondsLeft(10_000, 9_001), 1);
  assert.equal(secondsLeft(10_000, 25_000), 0, 'a throttled tab jumps straight to 0');
  assert.ok(isAlreadyRolledBack({ code: 5 }) && isAlreadyRolledBack({ code: 4 }) && !isAlreadyRolledBack({ code: 6 }));
  // A client fake: rollbackScope only asks what it applied last.
  const fake = { lastAppliedConfigs: () => ['network'] } as unknown as UbusClient;
  assert.deepEqual(rollbackScope(fake, ['dhcp']), ['dhcp']);
  assert.deepEqual(rollbackScope(fake), ['network'], 'falls back to what this client applied, not every staged config');

  const router = createMockRouter({ uci: { network: { lan: { '.type': 'interface' } } } });
  try {
    await uciSet('network', 'lan', { ipaddr: '192.168.9.1' });
    await uciApplyRollback(60);
    const apply = router.calls.find((c) => c.method === 'apply');
    assert.deepEqual(apply?.params, { rollback: true, timeout: 60 + ROLLBACK_MARGIN_S });
    await uciRollback();
  } finally { router.restore(); }

  const msg = (explainUnknownApply(new UbusError(7, 'Request timed out'), 110) as Error).message;
  assert.match(msg, /unclear whether the change was applied/);
  assert.match(msg, /within 110 seconds/);
  const other = new UbusError(2, 'Invalid argument');
  assert.equal(explainUnknownApply(other, 110), other);
});

test('a failed edit reverts only its own burst, not older edits waiting in the Changes bar', () => {
  const t = new Map([['system', 0], ['network', 50_000], ['dhcp', 55_000]]);
  assert.deepEqual(burstConfigs(t, 58_000).sort(), ['dhcp', 'network']);
  assert.deepEqual(burstConfigs(t, 90_000), [], 'nothing recent');
});

test('pending-change checks fail closed when uci changes cannot be read', async () => {
  const router = createMockRouter();
  router.handlers['uci.changes'] = () => ubusError(7);
  try {
    await assert.rejects(() => findExternalUciChanges(['network']), (e) => e instanceof ExternalChangesUnknownError);
    assert.match(String(await getExternalConflictWarning(['network'])), /Could not check/);
  } finally { router.restore(); }
});

test('Changes bar applies dhcp / uhttpd / rpcd edits with rollback (AGENTS.md §4)', async () => {
  for (const c of ['network', 'wireless', 'firewall', 'dhcp', 'uhttpd', 'rpcd']) assert.ok(RISKY_CONFIGS.has(c), c);
  const router = createMockRouter({ uci: { dhcp: { lan: { '.type': 'dhcp' } } } });
  try {
    await uciSet('dhcp', 'lan', { start: '120' });
    const r = await applyPendingChanges([{ config: 'dhcp' } as unknown as Parameters<typeof applyPendingChanges>[0][number]]);
    assert.equal(r.rollback, true);
    assert.equal(router.calls.find((c) => c.method === 'apply')?.params?.rollback, true);
    await uciRollback().catch(() => {});
  } finally { router.restore(); }
});

test('SSH: keys are written first, and password login cannot be turned off without a key', async () => {
  const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBx user@host';
  assert.equal(sshKeyCount(`# comment\n\n${key}\nnot a key`), 1);
  assert.match(sshLockoutProblem({ passwordAuth: false, rootPasswordAuth: true, keys: '' }), /Add at least one SSH public key/);
  assert.equal(sshLockoutProblem({ passwordAuth: false, rootPasswordAuth: false, keys: key }), '');
  assert.equal(sshLockoutProblem({ passwordAuth: true, rootPasswordAuth: true, keys: '' }), '');

  const cfg = { id: 'main', installed: true, port: '22', passwordAuth: false, rootPasswordAuth: false, keys: key };
  const router = createMockRouter({ uci: { dropbear: { main: { '.type': 'dropbear' } } } });
  router.handlers['file.write'] = () => ubusError(6);
  try {
    await assert.rejects(() => saveSsh(cfg), /Could not write the SSH keys/);
    assert.ok(!router.calls.some((c) => c.object === 'uci' && c.method === 'set'), 'password login untouched when the keys did not land');
    delete router.handlers['file.write'];
    router.handlers['file.write'] = () => [0];
    router.handlers['rc.init'] = () => [0];
    await saveSsh(cfg);
    const order = router.calls.map((c) => `${c.object}.${c.method}`);
    assert.ok(order.indexOf('file.write') < order.indexOf('uci.set'), 'keys before PasswordAuth=off');
  } finally { router.restore(); }
});

test('DHCP pool on a LAN wider than /24 is edited in the block it sits in', () => {
  // 10.0.0.1/16, start=300 -> 10.0.1.44 .. (was shown as 10.0.0.44 and saved back as start=44)
  const p = dhcpPoolToOctets('10.0.0.1', '255.255.0.0', '300', '50')!;
  assert.equal(p.prefix, '10.0.1.');
  assert.deepEqual([p.fromOctet, p.toOctet, p.crossesBlock], ['44', '93', false]);
  const back = dhcpOctetsToStartLimit('10.0.0.1', '255.255.0.0', p.fromOctet, p.toOctet, p.prefix);
  assert.deepEqual(back.ok && [back.start, back.limit], ['300', '50'], 'round-trip keeps the pool where it was');
  assert.equal(dhcpPoolBlock('10.0.0.1', '255.255.0.0', '10.0.1.'), '10.0.1.');
  assert.equal(dhcpPoolBlock('192.168.1.1', '255.255.255.0', '10.0.1.'), '192.168.1.', 'a block outside the network falls back');
  assert.equal(dhcpPoolToOctets('10.0.0.1', '255.255.0.0', '250', '20')!.crossesBlock, true);
  // /24 unchanged; explicit 0 is clamped to 1, an unset value still means the default.
  assert.equal(dhcpPoolToOctets('192.168.1.1', '255.255.255.0', '0', '10')!.fromOctet, '1');
  assert.equal(dhcpPoolToOctets('192.168.1.1', '255.255.255.0', '', '')!.fromOctet, '100');
});

test('a page whose module failed to load is recognised so Retry reloads instead of doing nothing', () => {
  assert.ok(isModuleLoadError(new TypeError('Failed to fetch dynamically imported module: http://r/flux/assets/Lan-1a2b.js')));
  assert.ok(isModuleLoadError(new TypeError('Importing a module script failed.')));
  assert.ok(isModuleLoadError(new Error('error loading dynamically imported module')));
  assert.equal(isModuleLoadError(new Error('Unknown screen: x')), false);
});
