// A4 Storage & Services > Services & Tasks on the Gateway (R1): each action is checked against the
// router itself (procd process, /etc/init.d/<svc> enabled, /etc/crontabs/root + crond), then put back.
// Service under test: sysntpd (harmless: the clock only stops syncing for a few seconds).
// Lifeline services (dnsmasq, dropbear, rpcd, …) must not offer Stop / Disable.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page, type Locator } from '@playwright/test';
import { sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { DUT, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

test.describe.configure({ mode: 'serial' });
const SVC = 'sysntpd';
const RUN = `a4-${Date.now().toString(36)}`; // unique per run: the log must show THIS task ran
const CMD = `logger -t flux-hil ${RUN}`;
const main = (page: Page) => page.locator('.main');
const pid = () => (trySh(DUT, 'pidof ntpd') ?? '').trim();
const enabled = () => trySh(DUT, `/etc/init.d/${SVC} enabled && echo yes || echo no`)?.trim() === 'yes';
const crontab = () => trySh(DUT, 'cat /etc/crontabs/root 2>/dev/null') ?? '';

/** The Gateway has one row for services and tasks; an access point has one for each. */
const CRON = ON_AP ? rowId('A4-CRON') : 'A4';
let cron0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  expect(pid(), 'ntpd runs').not.toBe('');
  expect(enabled(), `${SVC} enabled at boot`).toBe(true);
  cron0 = crontab();
});
test.afterAll(() => {
  if (!enabled()) {
    console.log('A4 afterAll: enabling sysntpd');
    sh(DUT, `/etc/init.d/${SVC} enable`);
  }
  if (!pid()) {
    console.log('A4 afterAll: starting sysntpd');
    sh(DUT, `/etc/init.d/${SVC} start`);
  }
  if (crontab() !== cron0) {
    console.log('A4 afterAll: restoring /etc/crontabs/root');
    sh(
      DUT,
      `grep -vF '${CMD}' /etc/crontabs/root > /tmp/hil-cron; cat /tmp/hil-cron > /etc/crontabs/root; rm -f /tmp/hil-cron; /etc/init.d/cron restart`
    );
  }
});

async function svcRow(page: Page): Promise<Locator> {
  await openRoute(page, 'services-tasks');
  await main(page).getByRole('searchbox', { name: 'Filter services' }).fill(SVC);
  const row = main(page)
    .locator('tr')
    .filter({ has: page.locator('td b').getByText(SVC, { exact: true }) })
    .first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  return row;
}
/** Clicks an action and its confirm (if the screen asks), then waits for the screen to settle. */
async function act(page: Page, row: Locator, name: string | RegExp, confirm: RegExp) {
  await row.getByRole('button', { name }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: confirm }), 5000);
  await page.waitForTimeout(1500);
}

test(`@mutate @a4 ${rowId('A4')} Services: Stop / Start / Restart / Disable / Enable sysntpd match procd and rc.d; lifelines cannot be stopped`, async ({
  page
}) => {
  test.setTimeout(400_000);
  await signIn(page, DUT);
  let row = await svcRow(page);
  await expect(row).toContainText('Running');

  await act(page, row, 'Stop', /^Stop$/);
  expect(await waitFor(() => pid() === '', 30_000), 'ntpd stopped').toBe(true);
  await expect(row.getByRole('button', { name: 'Start' })).toBeVisible({ timeout: 30_000 });
  await expect(row, 'shown as stopped').toContainText('Stopped');

  await act(page, row, 'Start', /^Start$/);
  expect(await waitFor(() => pid() !== '', 30_000), 'ntpd running').toBe(true);
  const p1 = pid();
  await expect(row, 'shown as running').toContainText('Running', { timeout: 30_000 });
  row = await svcRow(page);
  await act(page, row, 'Restart', /^Restart$/);
  expect(await waitFor(() => pid() !== '' && pid() !== p1, 30_000), 'restart = new ntpd process').toBe(true);
  proof(rowId('A4'), 'Stop, Start and Restart do so on the router, Restart with a new process');

  row = await svcRow(page);
  await act(page, row, 'Enabled', /^Disable$/);
  expect(await waitFor(() => !enabled(), 30_000), 'not started at boot (rc.d link gone)').toBe(true);
  await expect(row.getByRole('button', { name: 'Disabled' })).toBeVisible({ timeout: 30_000 });
  await act(page, row, 'Disabled', /^Enable$/);
  expect(await waitFor(() => enabled(), 30_000), 'started at boot again').toBe(true);
  proof(rowId('A4'), 'Disable and Enable change what starts at boot');
  await expect(row.getByRole('button', { name: 'Enabled' }), 'back to Enabled').toBeVisible({ timeout: 30_000 });
  proof(rowId('A4'), 'the page shows the state of the router after each');
  expect(pid(), 'still running after enable').not.toBe('');

  // Lifelines: no Stop, and the boot switch is locked with the reason.
  await main(page).getByRole('searchbox', { name: 'Filter services' }).fill('dropbear');
  const life = main(page)
    .locator('tr')
    .filter({ has: page.locator('td b').getByText('dropbear', { exact: true }) })
    .first();
  await expect(life).toBeVisible();
  await expect(life.getByRole('button', { name: 'Stop' })).toHaveCount(0);
  await expect(life.getByRole('button', { name: 'Enabled' })).toBeDisabled();
  proof(rowId('A4'), 'SSH has no Stop');
  expect(uciChanges(DUT)).toBe('');
});

test(`@mutate @a4 ${rowId('A4-CRON')} Scheduled task: Add lands in /etc/crontabs/root and crond runs it; Remove restores the file`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openRoute(page, 'services-tasks');
  await main(page)
    .getByRole('tab', { name: /^Scheduled Tasks \(\d+\)$/ })
    .or(main(page).getByRole('button', { name: /^Scheduled Tasks \(\d+\)$/ }))
    .first()
    .click();
  await main(page).getByRole('textbox', { name: 'Schedule (cron syntax)' }).fill('* * * * *');
  await main(page).getByRole('textbox', { name: 'Command' }).fill(CMD);
  await main(page).getByRole('button', { name: 'Add task' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Scheduled task saved' }).first()).toBeVisible({
    timeout: 30_000
  });
  expect(crontab(), 'line in /etc/crontabs/root').toContain(`* * * * * ${CMD}`);
  // crond really runs it: within ~70 s the tag shows up in the system log.
  expect(
    await waitFor(() => sh(DUT, 'logread -e flux-hil | tail -5; true').includes(RUN), 90_000, 10_000),
    'crond ran the task'
  ).toBe(true);
  proof(CRON, 'a task added on the page runs at its time');

  const taskRow = main(page)
    .locator('div, li')
    .filter({ hasText: CMD })
    .filter({ has: page.getByRole('button', { name: 'Remove task' }) })
    .last();
  await taskRow.getByRole('button', { name: 'Remove task' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Remove|Delete/ }), 3000);
  await expect(page.locator('.toast').filter({ hasText: 'Scheduled task removed' }).first()).toBeVisible({
    timeout: 30_000
  });
  expect(crontab(), '/etc/crontabs/root as before').toBe(cron0);
  proof(CRON, 'a removed task leaves the file as before');
});
