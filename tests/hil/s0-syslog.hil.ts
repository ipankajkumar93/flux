// Diagnostics & Logs > System Log on the Gateway (R1): messages written on the router with `logger`
// (and to /dev/kmsg) show up in the screen; Follow picks them up by itself, Filter and Log level narrow
// the list exactly, and with Follow off a new line appears only after Refresh. Read-only.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { changedConfigs, configSnapshot, sh, uciChanges } from './lib/router';
import { signIn, openRoute, pickTab } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');
const rows = (page: Page) => main(page).locator('.logbox .logrow');

test(`@sl1 ${rowId('SL1')} System Log: Follow, Filter, Log level, Refresh and Kernel log match what the router logged`, async ({
  page
}) => {
  test.setTimeout(300_000);
  const mark = `hilsl${Date.now()}`;
  const cfg0 = configSnapshot(DUT);
  await signIn(page, DUT);
  await openRoute(page, 'system-log');
  const follow = main(page).getByRole('checkbox', { name: 'Follow' });
  await expect(follow).toBeChecked();
  const filter = main(page).getByRole('textbox', { name: 'Filter messages' });
  await filter.fill(mark);
  await expect(rows(page)).toHaveText(['No messages match.']);

  // Follow on: two lines at different levels appear without touching anything.
  sh(DUT, `logger -t hil -p user.info "${mark}-info"; logger -t hil -p user.err "${mark}-err"`);
  await expect(rows(page)).toHaveCount(2, { timeout: 20_000 });
  await expect(rows(page).filter({ hasText: `${mark}-err` })).toContainText(/err/i);
  proof(rowId('SL1'), 'a line written on the router appears by itself');
  const level = main(page).getByRole('combobox', { name: 'Log level' });
  await level.selectOption({ label: 'Errors only' });
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText(`${mark}-err`);
  await level.selectOption({ label: 'Warnings & errors' });
  await expect(rows(page)).toHaveCount(1);
  await level.selectOption({ label: 'All levels' });
  proof(rowId('SL1'), 'Filter and Log level show only the matching lines');
  await expect(rows(page)).toHaveCount(2);

  // Follow off: a new line stays hidden until Refresh.
  await follow.uncheck({ force: true });
  sh(DUT, `logger -t hil -p user.notice "${mark}-late"`);
  await page.waitForTimeout(8_000);
  await expect(rows(page).filter({ hasText: `${mark}-late` }), 'not followed').toHaveCount(0);
  await main(page).getByRole('button', { name: 'Refresh' }).click();
  await expect(rows(page).filter({ hasText: `${mark}-late` })).toHaveCount(1, { timeout: 15_000 });
  expect(sh(DUT, `logread | grep -c "${mark}-"`).trim(), 'router has exactly the 3 lines').toBe('3');
  proof(rowId('SL1'), 'Follow off: nothing new until Refresh');

  // Kernel log: a line written to /dev/kmsg shows up after switching tabs, and the filter finds it.
  sh(DUT, `echo "${mark}-kmsg" > /dev/kmsg`);
  await pickTab(page, 'Kernel Log (dmesg)').click();
  const kfilter = main(page).getByRole('textbox', { name: 'Filter messages' });
  await kfilter.fill(`${mark}-kmsg`);
  await expect(rows(page)).toHaveCount(1, { timeout: 15_000 });
  expect(sh(DUT, `dmesg | grep -c "${mark}-kmsg"`).trim()).toBe('1');
  await kfilter.fill(`${mark}-err`);
  await expect(rows(page), 'and none of the other log').toHaveText(['No kernel log entries match.']);
  proof(rowId('SL1'), 'the kernel log has its own lines and filter');
  expect(uciChanges(DUT), 'read-only').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(DUT)), '/etc/config as before').toEqual([]);
  proof(rowId('SL1'), 'nothing is written');
});
