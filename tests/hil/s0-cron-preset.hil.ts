// Small Gateway (R1) controls:
//  A4-PRESET Services & Tasks > Scheduled Tasks: each choice of the schedule lists makes its cron
//    expression; every 15 minutes + Add task → `*/15 * * * * <cmd>` in /etc/crontabs/root (A4-CRON
//    proves crond runs tasks); Remove → the file as before.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sh } from './lib/router';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { chooseSchedule } from './lib/taskPage';

test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');
const crontab = () => sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true');
const CMD = 'logger -t flux-hil a4-preset';
let cron0 = '';
test.beforeAll(() => {
  cron0 = crontab();
});
test.afterAll(() => {
  if (crontab() !== cron0) {
    console.log('A4-PRESET afterAll: restoring crontab');
    sh(DUT, `cat > /etc/crontabs/root <<'EOF'\n${cron0.replace(/\n$/, '')}\nEOF\n/etc/init.d/cron restart; true`);
  }
});

test(`@mutate @a4p ${rowId('A4-PRESET')} Schedule lists → cron expression → crontab line; removed`, async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openRoute(page, 'services-tasks');
  await main(page)
    .getByRole('tab', { name: /^Scheduled Tasks \(\d+\)$/ })
    .or(main(page).getByRole('button', { name: /^Scheduled Tasks \(\d+\)$/ }))
    .first()
    .click();
  // Every kind of schedule; the last one stays and is saved.
  for (const cron of ['5 * * * *', '0 4 * * *', '30 22 * * 1-5', '0 4 31 * *', '0 4 29 2 *', '*/15 * * * *'])
    await chooseSchedule(page, cron);
  await main(page).getByRole('textbox', { name: 'Command' }).fill(CMD);
  proof(rowId('A4-PRESET'), 'each choice makes its schedule');
  await main(page).getByRole('button', { name: 'Add task' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Scheduled task saved' }).first()).toBeVisible({
    timeout: 30_000
  });
  expect(crontab()).toContain(`*/15 * * * * ${CMD}`);
  proof(rowId('A4-PRESET'), 'Add writes that line');
  const row = main(page)
    .locator('div, li')
    .filter({ hasText: CMD })
    .filter({ has: page.getByRole('button', { name: 'Remove task' }) })
    .last();
  await row.getByRole('button', { name: 'Remove task' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Remove|Delete/ }), 3000);
  await expect(page.locator('.toast').filter({ hasText: 'Scheduled task removed' }).first()).toBeVisible({
    timeout: 30_000
  });
  expect(crontab(), 'crontab as before').toBe(cron0);
  proof(rowId('A4-PRESET'), 'Remove leaves the file as before');
});
