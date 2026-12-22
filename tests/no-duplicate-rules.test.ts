import test from 'node:test';
import assert from 'node:assert/strict';
import { pauseDevice } from '../src/lib/parental';
import { setBlocked } from '../src/lib/devices';
import { createMockRouter, ubusError } from './helpers/mockRouter';

const MAC = 'AA:BB:CC:00:00:01';
const zones = {
  wan: { '.type': 'zone', name: 'wan', network: ['wan'] },
  lan: { '.type': 'zone', name: 'lan', network: ['lan'] }
};
type Rule = { '.type'?: string; name?: string; src_mac?: string };
const rulesFor = (r: ReturnType<typeof createMockRouter>, prefix: string) =>
  Object.values(r.uci.firewall as Record<string, Rule>).filter(
    (s) => s['.type'] === 'rule' && String(s.name).startsWith(prefix)
  );

// Regression (Phase 3, C-67 Medium, 2026-12-15): clearRuleIds swallowed every delete error (not only
// "already gone") and then added the new rules, leaving duplicates; and stage() had already undone the
// deletes staged before a failing one.
test('pause replaces old rules: missing ones are skipped, a real failure adds nothing', async () => {
  const router = createMockRouter({
    uci: {
      firewall: { ...zones, old1: { '.type': 'rule', name: 'Parental Pause: Kid', src_mac: MAC, target: 'REJECT' } }
    },
    handlers: { 'file.exec': () => ({ code: 0 }) }
  });
  try {
    await pauseDevice(MAC, 'Kid', ['old1', 'already_gone']);
    assert.equal(rulesFor(router, 'Parental Pause').length, 1, 'old rule replaced, not duplicated');

    const before = rulesFor(router, 'Parental Pause').length;
    router.handlers['uci.delete'] = () => ubusError(6);
    const id = Object.entries(router.uci.firewall as Record<string, Rule>).find(([, s]) =>
      String(s.name).startsWith('Parental Pause')
    )![0];
    await assert.rejects(() => pauseDevice(MAC, 'Kid', [id]));
    assert.equal(rulesFor(router, 'Parental Pause').length, before, 'nothing added after a failed delete');
  } finally {
    router.restore();
  }
});

// Regression (C-67): with a stale or failed device list, blocking again added a second Block rule.
test('blocking a device that already has a Block rule updates it instead of adding another', async () => {
  const router = createMockRouter({
    uci: {
      firewall: { ...zones, b1: { '.type': 'rule', name: 'Block: TV', src_mac: MAC, target: 'REJECT', enabled: '0' } }
    },
    handlers: { 'file.exec': () => ({ code: 0 }) }
  });
  try {
    await setBlocked(MAC, 'TV', true, null);
    assert.equal(rulesFor(router, 'Block:').length, 1);
  } finally {
    router.restore();
  }
});
