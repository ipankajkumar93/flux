// Phase 6 security: why Flux is not open to CSRF. The rpcd session travels inside the JSON-RPC body,
// never in a cookie, so a request another site makes cannot carry it. Pin that design: no cookies,
// no credentialed requests, and the session is the first parameter of every call Flux sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createMockRouter } from './helpers/mockRouter';
import { call, setSession } from '../src/lib/ubus';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : /\.(ts|svelte)$/.test(f) ? [p] : [];
  });
}

test('no source reads or writes cookies or sends credentialed requests', () => {
  for (const file of sources('src')) {
    const s = readFileSync(file, 'utf8');
    assert.ok(!/document\.cookie/.test(s), `${file} touches document.cookie`);
    assert.ok(!/credentials:\s*['"]include['"]|withCredentials/.test(s), `${file} sends credentials`);
  }
});

test('every call carries the session token in the JSON body, as JSON', async () => {
  const sid = 'c'.repeat(32);
  const sent: Array<{ ct: string | null; body: unknown }> = [];
  const router = createMockRouter({ handlers: { 'system.board': () => ({}) } });
  // createMockRouter swaps fetch; wrap whatever it installed to see the raw request.
  const inner = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ ct: new Headers(init.headers).get('content-type'), body: JSON.parse(String(init.body)) });
    return inner(url, init);
  }) as typeof fetch;
  try {
    setSession(sid);
    await call('system', 'board', {});
    const rpc = sent.at(-1)!.body as { method: string; params: unknown[] };
    assert.equal(sent.at(-1)!.ct, 'application/json');
    assert.equal(rpc.method, 'call');
    assert.equal(rpc.params[0], sid);
  } finally {
    globalThis.fetch = inner;
    router.restore();
  }
});
