// ubus.ts start-up in an unfriendly browser: a session hand-off in the URL when history.replaceState
// throws, a stored token that is not a session id, and a rollback window armed before a reload.
// Own process: all of this runs when the module loads.
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>([
  ['flux-session', 'not-a-session-id'],
  ['flux-rollback-pending', String(Date.now() + 60_000)]
]);
Object.assign(globalThis, {
  location: {
    hash: `#lan;flux_sid=${'d'.repeat(32)}`,
    pathname: '/flux/',
    search: '?confirm=1',
    hostname: '192.168.1.1',
    protocol: 'https:'
  },
  history: {
    replaceState: () => {
      throw new Error('SecurityError: replaceState is not allowed here');
    }
  },
  sessionStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k)
  },
  document: { hidden: false, documentElement: { setAttribute: () => {} } }
});

const ubus = await import('../src/lib/ubus');

test('a hand-off that cannot be taken out of the URL is not used; a malformed stored token is ignored', () => {
  assert.equal(ubus.getSession(), '0'.repeat(32), 'signed out: neither the hand-off nor the garbage token');
});

test('a rollback window armed before a reload still blocks new saves until it ends', () => {
  const left = ubus.pendingRollbackSeconds();
  assert.ok(left > 50 && left <= 60, `about a minute left (got ${left})`);
});
