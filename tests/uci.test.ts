import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { stagedCount } from '../src/lib/stores';
import { uciSet, uciDelete, uciApplyRollback, setSession, getStagedConfigs, resetRollbackGuard } from '../src/lib/ubus';

function installMockFetch(handler: (object: string, method: string, params: Record<string, unknown>) => [number, unknown?]) {
  resetRollbackGuard(false); // each test models one apply; the guard is covered in security-hardening.test.ts
  const calls: { object: string; method: string; params: Record<string, unknown> }[] = [];
  const prevFetch = globalThis.fetch;

  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    const [, object, method, params] = body.params as [string, string, string, Record<string, unknown>];
    calls.push({ object, method, params });
    const [status, data] = handler(object, method, params);
    return {
      ok: true,
      text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result: data !== undefined ? [status, data] : [status] })
    } as Response;
  }) as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = prevFetch;
    }
  };
}

test('uciDelete on missing option ignores NOT_FOUND/NO_DATA without reverting prior staged edits', async () => {
  setSession('1234567890abcdef1234567890abcdef');
  const mock = installMockFetch((object, method, params) => {
    if (object === 'uci' && method === 'set') return [0, {}];
    if (object === 'uci' && method === 'delete' && params.option === 'macfilter') return [4]; // NOT_FOUND
    if (object === 'uci' && method === 'delete' && params.option === 'txpower') return [5]; // NO_DATA
    if (object === 'uci' && method === 'apply') return [0, {}];
    return [0, {}];
  });

  try {
    await uciSet('wireless', 'default_radio0', { ssid: 'NewWifi' });
    await uciDelete('wireless', 'default_radio0', 'macfilter');
    await uciDelete('wireless', 'radio0', 'txpower');

    assert.deepEqual(getStagedConfigs(), ['wireless']);
    assert.equal(get(stagedCount), 1);

    await uciApplyRollback(120);
    assert.deepEqual(getStagedConfigs(), []);
    assert.equal(get(stagedCount), 0);
    assert.equal(
      mock.calls.some((c) => c.object === 'uci' && c.method === 'revert'),
      false
    );
    assert.equal(
      mock.calls.some((c) => c.object === 'uci' && c.method === 'apply'),
      true
    );
  } finally {
    mock.restore();
    setSession('00000000000000000000000000000000');
  }
});

test('uciDelete on missing section still reverts staged changes and throws', async () => {
  setSession('1234567890abcdef1234567890abcdef');
  const mock = installMockFetch((object, method) => {
    if (object === 'uci' && method === 'set') return [0, {}];
    if (object === 'uci' && method === 'delete') return [4]; // missing section
    if (object === 'uci' && method === 'revert') return [0, {}];
    return [0, {}];
  });

  try {
    await uciSet('wireless', 'default_radio0', { ssid: 'NewWifi' });
    await assert.rejects(() => uciDelete('wireless', 'nonexistent_section'), /NOT_FOUND/);
    assert.deepEqual(getStagedConfigs(), []);
    assert.equal(get(stagedCount), 0);
    assert.equal(
      mock.calls.some((c) => c.object === 'uci' && c.method === 'revert'),
      true
    );
  } finally {
    mock.restore();
    setSession('00000000000000000000000000000000');
  }
});

test('uciApplyRollback translates NO_DATA (5) into a plain-language message', async () => {
  setSession('1234567890abcdef1234567890abcdef');
  const mock = installMockFetch((object, method) => {
    if (object === 'uci' && method === 'apply') return [5]; // NO_DATA
    return [0, {}];
  });

  try {
    await assert.rejects(() => uciApplyRollback(120), /No pending configuration changes to apply\./);
  } finally {
    mock.restore();
    setSession('00000000000000000000000000000000');
  }
});
