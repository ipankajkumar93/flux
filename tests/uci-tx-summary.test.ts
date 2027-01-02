// What the Changes bar shows before Apply: every kind of staged UCI change in plain words, secrets
// masked, malformed entries skipped. Also the "nothing staged" and "nothing external" answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { createMockRouter } from './helpers/mockRouter';
import { fetchPendingDiffs, getExternalConflictWarning, summarizeUciChanges } from '../src/lib/uciTx';
import { setSession } from '../src/lib/ubus';
import { externalUciConfigs, stagedCount } from '../src/lib/stores';

test('summarizeUciChanges: set / add / remove / delete / other, with secrets masked', () => {
  const lines = summarizeUciChanges({
    wireless: [
      ['set', 'default_radio0', 'ssid', 'Home'],
      ['set', 'default_radio0', 'key', 'Secret-Pass-1!'],
      ['set', 'default_radio0', 'key', null],
      ['set', 'x', 'custom_opt', ['a', 'b']],
      ['set', 'newsec', null, null],
      ['add', 'cfg123', 'wifi-iface'],
      ['add', 'cfg124'],
      ['set', 'seg_test', 'dhcp'],
      ['remove', 'sec', 'ssid'],
      ['remove', 'sec', 'weird'],
      ['delete', 'sec'],
      ['rename', 'sec', 'new'],
      'not-an-entry' as unknown as unknown[]
    ],
    network: [
      ['set', 'wg0', 'private_key', ''],
      ['set', null, 'proto', 'dhcp']
    ],
    dhcp: 'not-a-list' as unknown as unknown[][]
  });
  assert.deepEqual(
    lines.map((l) => [l.config, l.op, l.value ?? null, l.summary]),
    [
      ['wireless', 'set', 'Home', 'Wi-Fi name (SSID) on "default_radio0" set to Home'],
      ['wireless', 'set', '••••••••', 'Wi-Fi password on "default_radio0" set to ••••••••'],
      ['wireless', 'set', '(empty)', 'Wi-Fi password on "default_radio0" set to (empty)'],
      ['wireless', 'set', 'a, b', 'wireless.custom_opt on "x" set to a, b'],
      ['wireless', 'set', '(empty)', 'Added newsec in wireless'],
      ['wireless', 'add', 'wifi-iface', 'Created wifi-iface "cfg123" in wireless'],
      ['wireless', 'add', '', 'Created section "cfg124" in wireless'],
      ['wireless', 'add', 'dhcp', 'Created dhcp "seg_test" in wireless'],
      ['wireless', 'remove', null, 'Removed Wi-Fi name (SSID) from "sec"'],
      ['wireless', 'remove', null, 'Removed weird from "sec"'],
      ['wireless', 'remove', null, 'Deleted "sec" from wireless'],
      ['wireless', 'rename', null, 'rename wireless.sec'],
      ['network', 'set', '(empty)', 'network.private_key on "wg0" set to (empty)'],
      ['network', 'set', 'dhcp', 'Connection type on "" set to dhcp']
    ]
  );
  assert.equal(lines[10]?.option, undefined, 'deleting a whole section names no option');
  assert.ok(!JSON.stringify(lines).includes('Secret-Pass-1!'), 'a Wi-Fi password never reaches the summary');
});

test('nothing staged: the count is 0 and no external configs are flagged; nothing external: no warning', async () => {
  const router = createMockRouter({ handlers: { 'uci.changes': () => ({}) } });
  try {
    setSession('a'.repeat(32));
    stagedCount.set(3);
    externalUciConfigs.set(['network']);
    assert.deepEqual(await fetchPendingDiffs(), []);
    assert.equal(get(stagedCount), 0);
    assert.deepEqual(get(externalUciConfigs), []);
    assert.equal(await getExternalConflictWarning(['network']), null);
  } finally {
    router.restore();
  }
});
