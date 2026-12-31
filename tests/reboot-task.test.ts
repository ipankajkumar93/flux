// The scheduled reboot is one line of the crontab, shown under Administration and under Scheduled Tasks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { schedTimeText } from '../src/lib/adminView';
import { loadCronTasks } from '../src/lib/services';
import { isRebootTask, loadRebootSchedule, rebootOf, saveRebootSchedule } from '../src/lib/system';

const CRON = '/etc/crontabs/root';
const router = (text: string) => createMockRouter({ files: { [CRON]: text } });

test('the reboot is recognised in the task list, a reboot command of the owner is not', async () => {
  const r = router('0 3 * * 1 /sbin/reboot\n15 4 * * 0 /sbin/reboot # flux-reboot\n');
  try {
    const tasks = await loadCronTasks();
    assert.deepEqual(
      tasks.map((t) => isRebootTask(t.command)),
      [false, true]
    );
    assert.deepEqual(rebootOf(tasks[1]!.schedule), await loadRebootSchedule());
  } finally {
    r.restore();
  }
});

test('a change or removal keeps every other line', async () => {
  const own = '# a note\nMAILTO=""\n0 3 * * 1 /sbin/reboot\n';
  const r = router(own + '15 4 * * 0 /sbin/reboot # flux-reboot\n');
  try {
    await saveRebootSchedule({ enabled: true, hour: 23, minute: 5, day: '6' });
    assert.equal(r.files[CRON], own + '5 23 * * 6 /sbin/reboot # flux-reboot\n');
    assert.deepEqual(await loadRebootSchedule(), { enabled: true, hour: 23, minute: 5, day: '6' });
    await saveRebootSchedule({ enabled: false, hour: 4, minute: 0, day: '*' });
    assert.equal(r.files[CRON], own);
    assert.equal((await loadRebootSchedule()).enabled, false);
  } finally {
    r.restore();
  }
});

test('a schedule set by hand that the form cannot show is not shown as another time', async () => {
  assert.equal(rebootOf('0 4 * * 7')?.day, '0', '7 is Sunday too');
  for (const odd of ['*/15 * * * *', '0 4 1 * *', '0 25 * * *', '0 4 * * 1-5', '@daily', '0 4 * 2 *'])
    assert.equal(rebootOf(odd), null, odd);
  const r = router('0 4 1 * * /sbin/reboot # flux-reboot\n');
  try {
    const s = await loadRebootSchedule();
    assert.equal(s.enabled, true);
    assert.equal(schedTimeText(s), '');
  } finally {
    r.restore();
  }
});
