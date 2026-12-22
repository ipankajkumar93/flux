import test from 'node:test';
import assert from 'node:assert/strict';
import { addCronLine, removeCronLine, addCronTask, removeCronTask } from '../src/lib/services';
import { createMockRouter } from './helpers/mockRouter';

const CRONTAB = [
  'MAILTO=""',
  '# flux-reboot',
  '0 4 * * * /sbin/reboot # flux-reboot',
  '*/5 * * * * /usr/libexec/rpcd/flux.monitor call probe_now # flux-wan-probe',
  '30 2 * * 0 /usr/bin/backup.sh',
  ''
].join('\n');

test('addCronLine / removeCronLine change exactly one line', () => {
  const added = addCronLine(CRONTAB, { schedule: '0 3 * * *', command: '/bin/true' });
  assert.ok(added.startsWith(CRONTAB.trimEnd()), 'everything else kept, in place');
  assert.match(added, /^0 3 \* \* \* \/bin\/true$/m);
  assert.equal(addCronLine(added, { schedule: '0  3 * * *', command: '/bin/true' }), added, 'no duplicate');

  const removed = removeCronLine(CRONTAB, { schedule: '30 2 * * 0', command: '/usr/bin/backup.sh' });
  assert.doesNotMatch(removed, /backup\.sh/);
  assert.match(removed, /flux-reboot/);
  assert.match(removed, /flux-wan-probe/);
  assert.match(removed, /^MAILTO=""$/m);
  assert.equal(
    removeCronLine(CRONTAB, { schedule: '1 1 1 1 1', command: '/missing' }),
    CRONTAB,
    'unknown task: no change'
  );
});

// Regression (Phase 3, C-72 High, 2026-12-15): a failed task-list load became [], and adding a task
// then rewrote the crontab from that empty list, deleting every other task (incl. Flux's own reboot
// and probe lines). Edits are now single-line changes against the file re-read just before writing.
test('addCronTask keeps every existing line even when the caller had no task list', async () => {
  let written = '';
  const router = createMockRouter({
    handlers: {
      'file.read': (p: { path?: string }) => (p?.path === '/etc/crontabs/root' ? { data: CRONTAB } : { data: '' }),
      'file.write': (p: { data?: string }) => {
        written = String(p?.data ?? '');
        return {};
      },
      'file.exec': () => ({ code: 0 })
    }
  });
  try {
    await addCronTask({ schedule: '0 3 * * *', command: '/bin/true' });
    for (const keep of ['flux-reboot', 'flux-wan-probe', 'backup.sh', 'MAILTO'])
      assert.match(written, new RegExp(keep));
    assert.match(written, /0 3 \* \* \* \/bin\/true/);

    await removeCronTask({ schedule: '30 2 * * 0', command: '/usr/bin/backup.sh' });
    assert.doesNotMatch(written, /backup\.sh/);
    assert.match(written, /flux-reboot/);
  } finally {
    router.restore();
  }
});
