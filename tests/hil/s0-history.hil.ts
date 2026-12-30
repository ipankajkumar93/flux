// A5 System & Admin > Change History on the Gateway (R1): a Flux change is recorded (who, page,
// config), Undo stages the earlier state in the Changes Bar (nothing applied yet), Apply + Keep puts the
// router back byte-exact (UCI and the running kernel hostname). (Undo refused while edits are staged:
// unit-tested in tests/change-history.test.ts; staging from the CLI would not reach Flux's rpcd session.)
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sh, uciGet, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, keepChanges, clickIfShown } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

const SYS = 'system.@system[0]';
const TMP = 'FluxHIL-A5';
const main = (page: Page) => page.locator('.main');
const panel = (page: Page, title: string) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: title }) });

let system0 = '';
let host0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  system0 = sh(DUT, 'uci export system');
  host0 = uciGet(DUT, `${SYS}.hostname`);
});
test.afterAll(() => {
  if (sh(DUT, 'uci export system') !== system0 || uciChanges(DUT)) {
    console.log('A5 afterAll: putting the hostname back over ssh');
    sh(DUT, `uci set ${SYS}.hostname='${host0}'; uci commit system; /etc/init.d/system reload`);
  }
});

test(`@mutate @a5 ${rowId('A5')} Change History: change recorded; Undo stages the earlier state; Apply + Keep -> system byte-exact, kernel hostname back`, async ({
  page
}) => {
  test.setTimeout(400_000);
  await signIn(page, DUT);
  // 1. A real change through Flux.
  await openRoute(page, 'administration');
  const gen = panel(page, 'General');
  await gen.getByRole('textbox', { name: 'Hostname' }).fill(TMP);
  await gen.getByRole('button', { name: 'Apply' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Keep|Confirm/ }), 5000);
  expect(await waitFor(() => uciGet(DUT, `${SYS}.hostname`) === TMP && uciChanges(DUT) === '', 60_000)).toBe(true);
  expect(await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname').trim() === TMP, 30_000)).toBe(true);

  // 2. Recorded at the top of Change History, with its config.
  await openRoute(page, 'change-history');
  const item = main(page).locator('.ch-item').first();
  await expect(item).toContainText('system', { timeout: 30_000 });
  await expect(item, 'who made it').toContainText(/\broot\b/);
  proof(rowId('A5'), 'a change is listed with who, page and what');
  await expect(item, 'on which page').toContainText('Administration');
  await expect(item, 'who made it').toContainText(/system/i);
  console.log('A5 newest entry:', (await item.innerText()).replace(/\s+/g, ' ').slice(0, 160));

  // 2b. View diff shows this change: the hostname line from the old value to the new one.
  const view = item.getByRole('button', { name: 'View diff', exact: true });
  await view.click();
  await expect(item.getByRole('button', { name: 'Hide diff', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(item, 'diff names the new hostname').toContainText(TMP, { timeout: 20_000 });
  await expect(item, 'diff names the old hostname').toContainText(host0);
  proof(rowId('A5'), 'View diff shows the old and the new value');
  await item.getByRole('button', { name: 'Hide diff', exact: true }).click();
  await expect(item).not.toContainText(TMP);

  // 3. Undo stages, nothing is applied yet.
  await item.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stage undo' }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /Staged \d+ change/ })
      .first()
  ).toBeVisible({ timeout: 30_000 });
  const staged = uciChanges(DUT);
  console.log('A5 staged by Undo:', staged.replace(/\n/g, ' | '));
  expect(staged).toContain(`hostname='${host0}'`);
  expect(uciGet(DUT, `${SYS}.hostname`), 'committed value unchanged until Apply').toBe(TMP);
  proof(rowId('A5'), 'Undo only stages');

  // 4. Apply from the Changes Bar under rollback, Keep.
  await page.getByRole('region', { name: 'Unsaved router changes' }).getByRole('button', { name: 'Apply' }).click();
  await clickIfShown(
    page
      .getByRole('dialog')
      .getByRole('button', { name: /Apply with rollback|Apply/ })
      .last(),
    5000
  );
  // Changes Bar applies confirm by themselves once the UI still answers; a Keep dialog only if one shows.
  if (
    await page
      .locator('[role="dialog"][aria-labelledby="ca-title"]')
      .waitFor({ state: 'visible', timeout: 15_000 })
      .then(
        () => true,
        () => false
      )
  )
    await keepChanges(page, 180_000);
  expect(
    await waitFor(() => uciChanges(DUT) === '' && sh(DUT, 'uci export system') === system0, 120_000),
    'system byte-exact as before'
  ).toBe(true);
  expect(
    await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname').trim() === host0, 30_000),
    'kernel hostname back'
  ).toBe(true);
  proof(rowId('A5'), 'applied: settings as before and the running name too');
});
