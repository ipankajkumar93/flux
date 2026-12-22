import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execOk, execErrorText } from '../src/lib/exec';
import { UbusError } from '../src/lib/ubus';
import { createMockRouter, ubusError } from './helpers/mockRouter';

test('execFile: success only on code 0; a reply without a code is not success', async () => {
  const replies: unknown[] = [{ code: 0, stdout: 'hi' }, { code: 2, stderr: 'bad' }, { stdout: 'no code' }, null];
  const router = createMockRouter({ handlers: { 'file.exec': () => replies.shift() } });
  try {
    assert.deepEqual(await execFile('/bin/x', ['a']), { ok: true, code: 0, stdout: 'hi', stderr: '' });
    assert.equal((await execFile('/bin/x')).ok, false);
    const noCode = await execFile('/bin/x');
    assert.equal(noCode.ok, false);
    assert.equal(noCode.code, null);
    assert.equal((await execFile('/bin/x')).ok, false, 'empty reply');
    const sent = router.calls.filter((c) => c.object === 'file' && c.method === 'exec').map((c) => c.params);
    assert.deepEqual(sent[0], { command: '/bin/x', params: ['a'] });
    assert.deepEqual(sent[1], { command: '/bin/x' }, 'no params key when none given (ACL match unchanged)');
  } finally {
    router.restore();
  }
});

test('execOk returns stdout or throws the error text; transport errors stay UbusError', async () => {
  const replies: unknown[] = [{ code: 0, stdout: 'out' }, { code: 1, stderr: 'boom\n' }, { code: 3 }];
  const router = createMockRouter({ handlers: { 'file.exec': () => replies.shift() ?? ubusError(6) } });
  try {
    assert.equal(await execOk('/bin/x'), 'out');
    await assert.rejects(() => execOk('/bin/x'), /^Error: boom$/);
    await assert.rejects(() => execOk('/bin/x'), /exited with 3/);
    await assert.rejects(
      () => execOk('/bin/x'),
      (e: unknown) => e instanceof UbusError && e.code === 6
    );
  } finally {
    router.restore();
  }
});

test('execErrorText explains not-found, ACL and timeout', () => {
  assert.match(execErrorText('wg', new UbusError(4, 'NOT_FOUND')), /not found on the router/);
  assert.match(execErrorText('wg', new UbusError(6, 'PERMISSION_DENIED')), /access rules/);
  assert.match(execErrorText('wg', new UbusError(7, 'TIMEOUT')), /did not respond in time/);
  assert.match(execErrorText('wg', new Error('x')), /Could not run `wg`: x/);
});
