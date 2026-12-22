import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { flashFirmware, testFirmware } from '../src/lib/firmware';
import { rebootingState } from '../src/lib/stores';
import { createMockRouter, ubusError } from './helpers/mockRouter';

// Regression (Phase 3, C-73 High, 2026-12-15): a reply without `code` counted as "image valid" and
// enabled the flash button. The check must fail closed right before sysupgrade.
test('testFirmware treats a missing or non-numeric code as an invalid image', async () => {
  let reply: Record<string, unknown> = {};
  const router = createMockRouter({ handlers: { 'rpc-sys.upgrade_test': () => reply } });
  try {
    assert.notEqual((await testFirmware()).code, 0, 'empty reply is not valid');
    reply = { code: '0' };
    assert.notEqual((await testFirmware()).code, 0, 'string code is not trusted');
    reply = { code: 0, stdout: 'ok' };
    assert.equal((await testFirmware()).code, 0);
  } finally {
    router.restore();
  }
});

// C-74: the "rebooting" overlay was set before upgrade_start and never cleared on failure, so the
// page reloaded and hid "Could not start the flash".
test('flashFirmware only shows the rebooting overlay once the flash has started', async () => {
  rebootingState.set({ active: false, startedAt: 0, reason: '' });
  const router = createMockRouter({ handlers: { 'rpc-sys.upgrade_start': () => ubusError(6) } });
  try {
    await assert.rejects(() => flashFirmware(true));
    assert.equal(get(rebootingState).active, false);
    router.handlers['rpc-sys.upgrade_start'] = () => ({});
    await flashFirmware(true);
    assert.equal(get(rebootingState).active, true);
  } finally {
    rebootingState.set({ active: false, startedAt: 0, reason: '' });
    router.restore();
  }
});
