// Small Gateway (R1) controls:
//  A4-PRESET Services & Tasks > Scheduled Tasks: each "Schedule preset" fills the cron field with its
//    expression; "Every 15 minutes" + Add task → `*/15 * * * * <cmd>` in /etc/crontabs/root (A4-CRON
//    proves crond runs tasks); Remove → the file as before.
//  PR-LINK Local Network > Ports & Routes "Manage in Network Segments ›" opens Network Segments.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sh, uciChanges } from './lib/router';
import { signIn, openRoute, clickIfShown, pickTab } from './lib/ui';
import { DUT, COLUMN, rowId, expectColumn } from './lib/dut';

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

test(`@mutate @a4p ${rowId('A4-PRESET')} Schedule preset → cron field → crontab line; removed`, async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openRoute(page, 'services-tasks');
  await main(page).getByRole('tab', { name: /^Scheduled Tasks \(\d+\)$/ }).or(main(page).getByRole('button', { name: /^Scheduled Tasks \(\d+\)$/ })).first().click();
  const preset = main(page).getByRole('combobox', { name: 'Schedule preset' });
  const field = main(page).getByRole('textbox', { name: 'Schedule (cron syntax)' });
  for (const [label, expr] of [['Every hour', '0 * * * *'], ['Daily at 04:00', '0 4 * * *'], ['Weekly (Sunday 04:00)', '0 4 * * 0'], ['Every 15 minutes', '*/15 * * * *']]) {
    await preset.selectOption({ label });
    await expect(field, label).toHaveValue(expr);
  }
  await main(page).getByRole('textbox', { name: 'Command' }).fill(CMD);
  await main(page).getByRole('button', { name: 'Add task' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Scheduled task saved' }).first()).toBeVisible({ timeout: 30_000 });
  expect(crontab()).toContain(`*/15 * * * * ${CMD}`);
  const row = main(page).locator('div, li').filter({ hasText: CMD }).filter({ has: page.getByRole('button', { name: 'Remove task' }) }).last();
  await row.getByRole('button', { name: 'Remove task' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Remove|Delete/ }), 3000);
  await expect(page.locator('.toast').filter({ hasText: 'Scheduled task removed' }).first()).toBeVisible({ timeout: 30_000 });
  expect(crontab(), 'crontab as before').toBe(cron0);
});

test(`@prlink ${rowId('PR-LINK')} Ports & Routes → Manage in Network Segments opens Network Segments`, async ({ page }) => {
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await pickTab(page, 'Ports & Routes').click();
  await main(page).getByRole('button', { name: 'Manage in Network Segments ›' }).click();
  await expect(page).toHaveURL(/#network-segments/);
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText('Network Segments');
  // Network Segments is a Gateway-only page: an Adopted AP shows the Managed by Gateway panel there.
  if (COLUMN === 'adopted') await expect(main(page)).toContainText('Managed by Gateway', { timeout: 20_000 });
  expect(uciChanges(DUT)).toBe('');
});
