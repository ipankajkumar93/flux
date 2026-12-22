// file.exec replies without an exit code are failures (never success), non-Error throws still
// read as text, and reply-shape errors name the call even when the bad part has no path.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as v from 'valibot';
import { execErrorText, execOk } from '../src/lib/exec';
import { parseOrNull, parseReply } from '../src/lib/schemas';
import { createMockRouter } from './helpers/mockRouter';
import { setSession } from '../src/lib/ubus';

test('execOk: no exit code and no stderr is a failure that says so', async () => {
  const router = createMockRouter({ handlers: { 'file.exec': () => ({ stdout: 'partial' }) } });
  try {
    setSession('a'.repeat(32));
    await assert.rejects(() => execOk('/usr/bin/apk', ['info']), /\/usr\/bin\/apk: no exit status from the router/);
  } finally {
    router.restore();
  }
});

test('execErrorText reads a thrown string', () => {
  assert.equal(execErrorText('/sbin/logread', 'boom'), 'Could not run `/sbin/logread`: boom');
});

test('parseReply names the call without a path for a top-level mismatch; parseOrNull treats no data as {}', () => {
  assert.throws(
    () => parseReply(v.string(), 5, 'system.info'),
    (e: unknown) =>
      e instanceof Error && e.message.startsWith('Unexpected reply from the router (system.info). Try again')
  );
  assert.deepEqual(parseOrNull(v.object({ a: v.optional(v.string()) }), undefined), {});
  assert.equal(parseOrNull(v.object({ a: v.string() }), undefined), null);
});
