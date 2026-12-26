// S-22: a session that arrives in the URL is only a claim. It is taken on the Keep/Revert page alone and
// stays provisional until the router accepts Keep or Revert from it; otherwise the user signs in again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter, type MockRouter } from './helpers/mockRouter';
import { keepChanges, revertChanges, setVerifiedConfirmTiming, startRollbackConfirm } from '../src/lib/confirm';
import {
  consumeHandoffSession,
  getSession,
  isHandoffPending,
  login,
  setSession,
  settleHandoff,
  UbusError
} from '../src/lib/ubus';
import { session, signInNotice } from '../src/lib/stores';

const FOREIGN = 'ab'.repeat(16);
const NONE = '0'.repeat(32);
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
Object.assign(globalThis, { history: { replaceState: () => {} } });
type Loc = { search: string; hash: string };

/** Open a link the way the browser does: `search` + `hash`, then the hand-off is consumed. */
function openLink(search: string): string | null {
  const loc = globalThis.location as unknown as Loc;
  const saved = { search: loc.search, hash: loc.hash };
  Object.assign(loc, { search, hash: `#lan;flux_sid=${FOREIGN}` });
  try {
    const sid = consumeHandoffSession();
    if (sid) {
      setSession(sid);
      session.set({ username: 'someone', readOnly: false });
    }
    return sid;
  } finally {
    Object.assign(loc, saved);
  }
}

async function withRouter(handlers: Record<string, () => unknown>, run: (r: MockRouter) => Promise<void>) {
  const router = createMockRouter({ handlers: { 'session.access': () => ({}), ...handlers } });
  setVerifiedConfirmTiming({ settleMs: 5, intervalMs: 5, requiredOk: 1 });
  signInNotice.set('');
  try {
    await run(router);
  } finally {
    setVerifiedConfirmTiming({ settleMs: 5000, intervalMs: 2000, requiredOk: 2 });
    await settleHandoff(true);
    signInNotice.set('');
    setSession(NONE);
    router.restore();
  }
}

const refuse = (code: number) => () => {
  throw new UbusError(code, `ubus ${code}`);
};

test('a session in a link without the Keep/Revert question is ignored', async () => {
  await withRouter({}, async () => {
    assert.equal(openLink(''), null);
    assert.equal(openLink('?confirm=0'), null);
    assert.equal(isHandoffPending(), false);
    assert.notEqual(getSession(), FOREIGN);
  });
});

test('Keep accepted by the router turns the handed-over session into a normal sign-in', async () => {
  await withRouter({ 'uci.confirm': () => ({}) }, async () => {
    assert.equal(openLink('?confirm=1'), FOREIGN);
    assert.equal(isHandoffPending(), true, 'provisional until the router answers');
    startRollbackConfirm('LAN IP', { timeout: 30 });
    await keepChanges();
    await tick();
    assert.equal(isHandoffPending(), false);
    assert.equal(getSession(), FOREIGN, 'still signed in');
    assert.equal(get(session).username, 'someone');
    assert.equal(get(signInNotice), '');
  });
});

test('Keep refused because nothing was pending: signed out, and the sign-in screen says why', async () => {
  await withRouter({ 'uci.confirm': refuse(5) }, async (router) => {
    openLink('?confirm=1');
    startRollbackConfirm('Forged link', { timeout: 30 });
    await keepChanges();
    await tick();
    assert.equal(getSession(), NONE);
    assert.equal(get(session).username, null);
    assert.equal(isHandoffPending(), false);
    assert.match(get(signInNotice), /did not confirm this sign-in link/);
    assert.ok(router.calls.some((c) => c.object === 'session' && c.method === 'destroy'));
  });
});

test('Revert: kept signed in when the router accepts it, signed out when it does not', async () => {
  await withRouter({ 'uci.rollback': () => ({}) }, async () => {
    openLink('?confirm=1');
    startRollbackConfirm('HTTPS redirect', { timeout: 30 });
    await revertChanges();
    await tick();
    assert.equal(getSession(), FOREIGN);
  });
  await withRouter({ 'uci.rollback': refuse(6) }, async () => {
    openLink('?confirm=1');
    startRollbackConfirm('Forged link', { timeout: 30 });
    await revertChanges();
    await tick();
    assert.equal(getSession(), NONE);
    assert.match(get(signInNotice), /Sign in to continue/);
  });
});

test('a normal sign-in is never affected by a refused Keep, and signing in ends the provisional state', async () => {
  await withRouter({ 'uci.confirm': refuse(5) }, async () => {
    await login('root', 'x');
    const mine = getSession();
    startRollbackConfirm('Own change', { timeout: 30 });
    await keepChanges();
    await tick();
    assert.equal(getSession(), mine, 'still signed in');

    openLink('?confirm=1');
    assert.equal(isHandoffPending(), true);
    await login('root', 'x');
    assert.equal(isHandoffPending(), false);
  });
});
