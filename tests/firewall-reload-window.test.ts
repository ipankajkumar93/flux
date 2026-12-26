// U-FW-RELOAD: the extra firewall reload belongs to the change. A failed one must not hide the
// Keep/Revert dialog, and it runs before the router is checked and confirmed (S-37).
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { firewallApply, uciSet } from '../src/lib/ubus';
import { applyZoneRun, firewallDeps } from '../src/lib/firewallRun';
import type { FwZone } from '../src/lib/firewall';
import { toasts } from '../src/lib/toast';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const firewall = () => ({ firewall: { lan: { '.type': 'zone', '.name': 'lan', name: 'lan', input: 'ACCEPT' } } });

function setup(reloadFails: boolean) {
  const router = createMockRouter({ uci: firewall() });
  router.execHandlers.unshift({
    match: (c) => c === '/etc/init.d/firewall',
    reply: () => (reloadFails ? ubusError(1) : { code: 0 })
  });
  return router;
}
const order = (r: ReturnType<typeof createMockRouter>) =>
  r.calls
    .map((c) =>
      c.object === 'file' && c.params.command === '/etc/init.d/firewall' ? 'reload' : `${c.object}.${c.method}`
    )
    .filter((c) => ['uci.apply', 'reload', 'uci.confirm'].includes(c));

test('zone change with a failing reload: a warning, and the Keep/Revert dialog still opens', async () => {
  const router = setup(true);
  try {
    toasts.set([]);
    const dialogs: string[] = [];
    const errors: string[] = [];
    const ok = await applyZoneRun(
      {
        id: 'lan',
        name: 'lan',
        input: 'REJECT',
        output: 'ACCEPT',
        forward: 'REJECT',
        masq: false,
        network: ['lan']
      } as unknown as FwZone,
      () => {},
      async () => {},
      {
        ...firewallDeps,
        saveZone: async () => {
          await uciSet('firewall', 'lan', { input: 'REJECT' });
          await firewallApply(true, 120);
        },
        startRollbackConfirm: ((label: string) =>
          void dialogs.push(label)) as unknown as typeof firewallDeps.startRollbackConfirm,
        toast: (m: string, k?: string) => void (k === 'error' && errors.push(m))
      } as unknown as typeof firewallDeps
    );
    assert.equal(ok, true);
    assert.deepEqual(dialogs, ['Firewall zone "lan"']);
    assert.deepEqual(errors, []);
    assert.match(
      get(toasts)
        .map((x) => x.msg)
        .join(' '),
      /did not reload/
    );
    assert.ok(!order(router).includes('uci.confirm'), 'nothing is confirmed before the user keeps it');
  } finally {
    router.restore();
  }
});

test('verified apply: the reload runs inside the rollback window, before the confirm', async () => {
  const router = setup(false);
  try {
    await uciSet('firewall', 'lan', { input: 'ACCEPT' });
    await firewallApply(false);
    assert.deepEqual(order(router), ['uci.apply', 'reload', 'uci.confirm']);
  } finally {
    router.restore();
  }
});
