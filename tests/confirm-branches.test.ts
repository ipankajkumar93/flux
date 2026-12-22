// Apply-with-rollback edge cases: settling an unnamed earlier confirmation (kept, or already rolled
// back with a revert that fails), the default 90 s window, a beacon hand-off that must not carry the
// Gateway's session, and hand-off URLs with a custom port and no query.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter } from './helpers/mockRouter';
import {
  buildHandoffUrl,
  confirmState,
  keepChanges,
  revertChanges,
  setVerifiedConfirmTiming,
  startRollbackConfirm
} from '../src/lib/confirm';
import type { UbusClient } from '../src/lib/ubus';

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** A beacon client fake: only what settling a previous confirmation uses. */
function fakeClient(opts: { confirmCode?: number; revertThrows?: boolean }) {
  const calls: string[] = [];
  const client = {
    targetIp: '192.168.1.2',
    getSession: () => 'cd'.repeat(16),
    call: async (obj: string, method: string) => {
      calls.push(`${obj}.${method}`);
      return {};
    },
    uciConfirm: async () => {
      calls.push('uci.confirm');
      if (opts.confirmCode) throw Object.assign(new Error(`ubus ${opts.confirmCode}`), { code: opts.confirmCode });
      return {};
    },
    uciRollback: async () => ({}),
    uciRevert: async (cfg?: string) => {
      calls.push(`uci.revert:${cfg ?? '*'}`);
      if (opts.revertThrows) throw new Error('revert failed');
    }
  } as unknown as UbusClient;
  return { client, calls };
}

test('an unnamed earlier confirmation is kept (history without a label) or reported as rolled back', async () => {
  const router = createMockRouter();
  try {
    const kept = fakeClient({});
    startRollbackConfirm('', { timeout: 30, client: kept.client });
    startRollbackConfirm('Gateway LAN', { timeout: 30 });
    await tick();
    assert.ok(kept.calls.includes('uci.confirm'));
    await revertChanges();

    // Already rolled back, no configs known: revert everything staged; a failing revert is ignored.
    const gone = fakeClient({ confirmCode: 5, revertThrows: true });
    let reverted = 0;
    startRollbackConfirm('', { timeout: 30, client: gone.client, onRevert: () => reverted++ });
    startRollbackConfirm('Gateway DHCP', { timeout: 30 });
    await tick();
    assert.ok(gone.calls.includes('uci.revert:*'));
    assert.equal(reverted, 1);
    await revertChanges();
  } finally {
    router.restore();
  }
});

test('the default window is 90 s; a beacon hand-off never carries the Gateway session', async () => {
  const router = createMockRouter();
  try {
    startRollbackConfirm('Default window');
    assert.equal(get(confirmState).totalSeconds, 90);
    await revertChanges();

    const beacon = fakeClient({});
    startRollbackConfirm('Beacon LAN', { timeout: 30, client: beacon.client, newIp: '192.168.50.1' });
    const url = String(get(confirmState).newUrl ?? '');
    assert.match(url, /\/\/192\.168\.50\.1\//);
    assert.ok(!url.includes('cd'.repeat(16)), 'a beacon session token is never put in the URL');
    await revertChanges();
  } finally {
    router.restore();
  }
});

test('buildHandoffUrl keeps a custom port and adds no "?" without a query', () => {
  const url = buildHandoffUrl({ host: '10.0.0.1', protocol: 'https:', port: '8443' });
  assert.match(url, /^https:\/\/10\.0\.0\.1:8443\/flux\/(#.*)?$/);
  assert.ok(!url.includes('?'));
});

test('Keep pressed twice runs once; a Keep overtaken by a newer change leaves the new dialog alone', async () => {
  const router = createMockRouter({ handlers: { 'session.access': () => ({}), 'uci.confirm': () => ({}) } });
  setVerifiedConfirmTiming({ settleMs: 40, intervalMs: 5, requiredOk: 1 });
  try {
    startRollbackConfirm('Double press', { timeout: 30 });
    const first = keepChanges();
    await keepChanges(); // returns at once: the first press is still checking
    await first;
    assert.equal(router.calls.filter((c) => c.object === 'uci' && c.method === 'confirm').length, 1);

    startRollbackConfirm('Overtaken', { timeout: 30 });
    const stale = keepChanges();
    startRollbackConfirm('Newer change', { timeout: 30 });
    await stale;
    // The stale Keep stops; the newer dialog stays open and unconfirmed (the overtaken change is
    // settled separately, in the background, like any earlier confirmation).
    assert.equal(get(confirmState).active, true);
    assert.notEqual(get(confirmState).lifecycle, 'confirmed');
    assert.equal(get(confirmState).label, 'Newer change');
    await revertChanges();
  } finally {
    setVerifiedConfirmTiming({ settleMs: 5000, intervalMs: 2000, requiredOk: 2 });
    router.restore();
  }
});
