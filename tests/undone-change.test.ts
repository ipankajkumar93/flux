// HW-104: an undone change must not stay staged in the session when the browser was out of contact or was reloaded.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter } from './helpers/mockRouter';
import {
  applyWithVerifiedConfirm,
  confirmState,
  resumeKeepWindow,
  revertChanges,
  startRollbackConfirm
} from '../src/lib/confirm';
import { UNDONE_TIMING, forgetKeepWindow, rememberKeepWindow, rememberedKeepWindow } from '../src/lib/undoneChange';
import type { UbusClient } from '../src/lib/ubus';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
UNDONE_TIMING.everyMs = 10;
afterEach(() => forgetKeepWindow());

/** A router that does not answer until `back()`. `code`: what uci.rollback answers then. */
function away(rollback: 'fails' | 'works' = 'fails') {
  let there = false;
  const reverts: string[] = [];
  const client = {
    getSession: () => 'ab'.repeat(16),
    call: async () => ({}),
    uciRollback: async () => {
      if (rollback === 'fails') throw new Error('timeout');
      return {};
    },
    uciRevert: async (cfg?: string) => {
      if (!there) throw new Error('timeout');
      reverts.push(cfg ?? '*');
    }
  } as unknown as UbusClient;
  return { client, reverts, back: () => (there = true) };
}

test('router away at the rollback: the staged edits go as soon as it answers again', async () => {
  const r = away('works');
  startRollbackConfirm('Wi-Fi', { timeout: 30, client: r.client, configs: ['wireless', 'network'] });
  await revertChanges();
  await wait(40);
  assert.deepEqual(r.reverts, []);
  r.back();
  await wait(40);
  assert.deepEqual(r.reverts, ['wireless', 'network']);
  await wait(40);
  assert.equal(r.reverts.length, 2, 'once');
});

test('the rollback itself did not get through: cleaning waits for the timer of the router', async () => {
  const r = away('fails');
  r.back();
  startRollbackConfirm('Wi-Fi', { timeout: 30, client: r.client, configs: ['wireless'] });
  await revertChanges();
  await wait(50);
  // Once at once; again only after the router has undone the change, because that stages the edits once more.
  assert.deepEqual(r.reverts, ['wireless']);
});

test('a newer change stops the cleaning of the old one', async () => {
  const r = away('works');
  startRollbackConfirm('Old', { timeout: 30, client: r.client, configs: ['wireless'] });
  await revertChanges();
  const other = away('works');
  startRollbackConfirm('New', { timeout: 30, client: other.client, configs: ['dhcp'] });
  r.back();
  await wait(50);
  assert.deepEqual(r.reverts, [], 'the edits of the new change are not touched');
  other.back();
  await revertChanges();
});

test('reload before Keep: the countdown is shown again and still belongs to the same configs', async () => {
  const router = createMockRouter();
  try {
    startRollbackConfirm('Wi-Fi for 5 GHz', { timeout: 60, configs: ['wireless'] });
    const kept = rememberedKeepWindow();
    assert.deepEqual([kept?.label, kept?.configs], ['Wi-Fi for 5 GHz', ['wireless']]);
    await revertChanges();
    await wait(20);
    assert.equal(rememberedKeepWindow(), null, 'undone and clean: nothing to remember');

    rememberKeepWindow({
      label: 'Again',
      configs: ['wireless'],
      deadline: Date.now() + 40_000,
      undoneBy: Date.now() + 60_000
    });
    resumeKeepWindow();
    const s = get(confirmState);
    assert.deepEqual([s.active, s.label], [true, 'Again']);
    assert.ok(s.seconds > 35 && s.seconds <= 40);
    await revertChanges();
  } finally {
    router.restore();
  }
});

test('reload after the time was over: no countdown, the staged rest is taken away', async () => {
  const router = createMockRouter();
  try {
    rememberKeepWindow({
      label: 'Late',
      configs: ['wireless'],
      deadline: Date.now() - 30_000,
      undoneBy: Date.now() - 1000
    });
    resumeKeepWindow();
    await wait(30);
    assert.equal(get(confirmState).active, false);
    assert.ok(router.calls.some((c) => c.object === 'uci' && c.method === 'revert' && c.params.config === 'wireless'));
    assert.equal(rememberedKeepWindow(), null);
  } finally {
    router.restore();
  }
});

test('another session or a damaged note is ignored: fresh edits of a new sign-in are never dropped', () => {
  const router = createMockRouter();
  try {
    const w = { label: 'x', configs: ['wireless'], deadline: Date.now() + 40_000, undoneBy: Date.now() + 60_000 };
    for (const bad of [{ ...w, owner: 'someone!' }, { ...w, owner: '' }, 'garbage']) {
      sessionStorage.setItem('flux.keepWindow', typeof bad === 'string' ? bad : JSON.stringify(bad));
      assert.equal(rememberedKeepWindow(), null);
    }
    rememberKeepWindow({ ...w, configs: ['wire less;'] });
    assert.equal(rememberedKeepWindow(), null);
  } finally {
    router.restore();
  }
});

test('a change that confirms itself: remembered only for cleaning, forgotten when kept', async () => {
  let confirmed = 0;
  let during: ReturnType<typeof rememberedKeepWindow> = null;
  const router = createMockRouter({
    handlers: {
      'uci.confirm': () => {
        during = rememberedKeepWindow();
        confirmed++;
        return {};
      }
    }
  });
  try {
    await applyWithVerifiedConfirm({ configs: ['firewall'], timeout: 30 });
    assert.equal(confirmed, 1);
    assert.equal((during as { deadline: number } | null)?.deadline, 0, 'a reload would not ask to keep it');
    assert.equal(rememberedKeepWindow(), null);
  } finally {
    router.restore();
  }
});
