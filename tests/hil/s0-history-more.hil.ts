// Change History on the Gateway, the awkward cases: undo of an old change after newer ones (HIST-01), secrets, long
// and outside changes (HIST-02), undo of a firewall change (HIST-03), a full history (HIST-04, size only: the
// firmware upgrade is part of the FIRM rows). The history folder is put back as it was after each row.
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn, rowId } from './lib/dut';
import { configSnapshot, restoreConfigs, sh, uciChanges, uciGet, waitFor } from './lib/router';
import { clickIfShown, keepChanges, openRoute, signIn } from './lib/ui';
import { proof } from './lib/proof';

test.skip(ON_AP, 'Gateway rows');

const SYS = 'system.@system[0]';
const LAPTOP = '192.168.1.132';
const main = (page: Page) => page.locator('.main');
const items = (page: Page) => main(page).locator('.ch-item');
let before: Record<string, string> = {};

test.beforeAll(() => expectColumn());
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
  sh(DUT, 'rm -rf /tmp/hil-history && cp -a /etc/flux/history /tmp/hil-history');
});
test.afterEach(() => {
  const left = restoreConfigs(DUT, before);
  if (left.length) console.log(`history-more: ${left.join(', ')} put back`);
  sh(
    DUT,
    '[ -s /tmp/hil-history/index.json ] && rm -rf /etc/flux/history && cp -a /tmp/hil-history /etc/flux/history && rm -rf /tmp/hil-history'
  );
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});

async function setHostname(page: Page, name: string) {
  await openRoute(page, 'administration');
  const card = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'General' }) });
  await card.getByRole('textbox', { name: 'Hostname' }).fill(name);
  await card.getByRole('button', { name: 'Apply' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Keep|Confirm/ }), 5000);
  expect(await waitFor(() => uciGet(DUT, `${SYS}.hostname`) === name && uciChanges(DUT) === '', 60_000), name).toBe(
    true
  );
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
}

/** Undo of the nth entry (0 = newest), up to the staged state. Returns what the dialog said. */
async function stageUndo(page: Page, nth: number): Promise<string> {
  await items(page).nth(nth).getByRole('button', { name: 'Undo', exact: true }).click();
  const dlg = page.getByRole('dialog').filter({ hasText: 'Stage undo for this change?' });
  await expect(dlg).toBeVisible();
  const said = (await dlg.innerText()).replace(/\s+/g, ' ');
  await dlg.getByRole('button', { name: 'Stage undo' }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /Staged \d+ change/ })
      .first()
  ).toBeVisible({ timeout: 30_000 });
  return said;
}

/** Changes Bar > Apply; returns the arguments of the `uci apply` call Flux sent. */
async function applyBar(page: Page): Promise<string> {
  let applied = '';
  page.on('request', (r) => {
    const m = /"uci","apply",(\{[^}]*\})/.exec((r.postData() ?? '').replace(/\s/g, ''));
    if (m) applied = m[1]!;
  });
  await page.getByRole('region', { name: 'Unsaved router changes' }).getByRole('button', { name: 'Apply' }).click();
  await clickIfShown(
    page
      .getByRole('dialog')
      .getByRole('button', { name: /Apply with rollback|Apply/ })
      .last(),
    5000
  );
  const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  if (
    await dlg.waitFor({ state: 'visible', timeout: 15_000 }).then(
      () => true,
      () => false
    )
  )
    await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 120_000), 'applied').toBe(true);
  return applied;
}

test(`@mutate @histmore ${rowId('HIST-01')} Undo the first of three changes of the same setting: the dialog names the later ones, the first value comes back`, async ({
  page
}) => {
  test.setTimeout(500_000);
  const host0 = uciGet(DUT, `${SYS}.hostname`);
  await signIn(page, DUT);
  for (const n of ['FluxHIL-H1', 'FluxHIL-H2', 'FluxHIL-H3']) await setHostname(page, n);
  await openRoute(page, 'change-history');
  await expect(items(page).nth(2)).toContainText('system', { timeout: 30_000 });
  const said = await stageUndo(page, 2);
  console.log(`HIST-01 dialog: ${said}`);
  expect(said, 'the two later changes are named').toMatch(/2 later change/);
  proof('HIST-01', 'the dialog says how many later changes go too');
  const staged = uciChanges(DUT);
  console.log(`HIST-01 staged: ${staged.replace(/\n/g, ' | ')}`);
  expect(staged.split('\n').filter(Boolean), 'only the named value').toHaveLength(1);
  expect(staged).toContain(`hostname='${host0}'`);
  proof('HIST-01', 'only the named value is staged');
  await applyBar(page);
  expect(uciGet(DUT, `${SYS}.hostname`)).toBe(host0);
  expect(await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname') === host0, 30_000), 'the running name too').toBe(
    true
  );
  proof('HIST-01', 'applied: the first value is back');
  await openRoute(page, 'change-history');
  await main(page).getByRole('button', { name: 'Refresh' }).click();
  // The refresh puts the new entry on top: open whatever is first then.
  await expect(async () => {
    const view = items(page).first().getByRole('button', { name: 'View diff' });
    if (await view.isVisible()) await view.click();
    await expect(items(page).first(), 'the undo itself is in the history').toContainText('FluxHIL-H3', {
      timeout: 5_000
    });
  }).toPass({ timeout: 40_000 });
  proof('HIST-01', 'the undo is an entry of its own');
});

test(`@mutate @histmore ${rowId('HIST-02')} A change made outside Flux with a password and 200 lines: named as outside, password masked, unchanged lines on request`, async ({
  page
}) => {
  test.setTimeout(400_000);
  const secret = 'HilSecret-4711';
  await signIn(page, DUT);
  await setHostname(page, 'FluxHIL-H0'); // the history now knows the committed state
  sh(
    DUT,
    `uci set system.hiltest=hiltest; uci set system.hiltest.password='${secret}'; i=0; while [ $i -lt 200 ]; do uci add_list system.hiltest.line="value-$i"; i=$((i+1)); done; uci commit system`
  );
  await setHostname(page, 'FluxHIL-H9');
  await openRoute(page, 'change-history');
  await main(page).getByRole('button', { name: 'Refresh' }).click();
  const item = items(page).filter({ hasText: 'Outside Flux' }).first();
  await item.getByRole('button', { name: 'View diff' }).click();
  await expect(item).toContainText('value-199', { timeout: 30_000 });
  const diff = await item.innerText();
  expect(
    Array.from({ length: 200 }, (_, i) => `value-${i}`).filter((v) => !new RegExp(`${v}\\b`).test(diff)),
    'all 200 lines'
  ).toEqual([]);
  proof('HIST-02', 'a change made outside Flux is marked as outside');
  proof('HIST-02', '200 lines are readable');
  await expect(item, 'password hidden').not.toContainText(secret);
  await expect(item).toContainText('••••••');
  const lines = item.locator('.hd-line');
  const changed = await lines.count();
  await item.getByRole('checkbox', { name: 'Show unchanged lines' }).check({ force: true });
  expect(await lines.count(), 'more lines with the unchanged ones').toBeGreaterThan(changed);
  proof('HIST-02', 'unchanged lines appear on request');
  console.log(`HIST-02 ${changed} changed lines, ${await lines.count()} with the unchanged ones`);
  await item.getByRole('button', { name: 'Reveal secrets' }).click();
  await expect(item, 'shown when asked for').toContainText(secret);
  proof('HIST-02', 'a password in it is hidden until asked for');
});

test(`@mutate @histmore ${rowId('HIST-03')} Undo of a firewall change: the dialog warns, and it is applied with the router's own way back armed`, async ({
  page
}) => {
  test.setTimeout(500_000);
  await signIn(page, DUT);
  const fw0 = sh(DUT, 'uci export firewall');
  await openRoute(page, 'devices');
  await main(page).locator('tr').filter({ hasText: LAPTOP }).first().click();
  const panel = page.getByRole('dialog', { name: 'Device details' });
  await panel.getByRole('button', { name: 'Block Internet' }).click();
  await expect(panel.getByRole('button', { name: 'Unblock Internet' })).toBeVisible({ timeout: 90_000 });
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000)).toBe(true);
  await page.keyboard.press('Escape');
  await openRoute(page, 'change-history');
  await main(page).getByRole('button', { name: 'Refresh' }).click();
  await expect(items(page).first()).toContainText('firewall', { timeout: 30_000 });
  const said = await stageUndo(page, 0);
  console.log(`HIST-03 dialog: ${said}`);
  expect(said).toMatch(/firewall can change how you reach this router/);
  proof('HIST-03', 'the dialog warns that you may lose the router');
  const applied = await applyBar(page);
  console.log(`HIST-03 uci apply ${applied}`);
  expect(applied, 'rollback armed').toMatch(/"rollback":true/);
  proof('HIST-03', 'applied with the way back armed');
  expect(sh(DUT, 'uci export firewall'), 'firewall as before').not.toContain('Block:');
  expect(sh(DUT, 'uci export firewall'), 'the whole firewall file').toBe(fw0);
  proof('HIST-03', 'the firewall is as before the change');
});

test(`@mutate @histmore ${rowId('HIST-04')} 500 entries in the history: the next change drops the oldest, the file stays small, the page opens`, async ({
  page
}) => {
  test.setTimeout(400_000);
  await signIn(page, DUT);
  await setHostname(page, 'FluxHIL-H4');
  // 500 copies of a real entry with older times.
  sh(
    DUT,
    `ucode -e 'let fs = require("fs"), p = "/etc/flux/history/index.json", i = json(fs.readfile(p)), e = i.entries[length(i.entries) - 1], l = []; for (let k = 0; k < 500; k++) push(l, { ...e, id: sprintf("%d-0", e.ts - 1000 + k), ts: e.ts - 1000 + k }); i.entries = [...l, e]; fs.writefile(p, sprintf("%J", i));'`
  );
  const count = () =>
    Number(sh(DUT, `ucode -e 'print(length(json(require("fs").readfile("/etc/flux/history/index.json")).entries))'`));
  expect(count()).toBe(501);
  const oldest = Number(
    sh(DUT, `ucode -e 'print(json(require("fs").readfile("/etc/flux/history/index.json")).entries[0].ts)'`)
  );
  await openRoute(page, 'change-history');
  await main(page).getByRole('button', { name: 'Refresh' }).click();
  await expect(items(page).first(), 'the page opens with 501').toBeVisible({ timeout: 30_000 });
  await setHostname(page, 'FluxHIL-H5');
  expect(count(), 'oldest dropped').toBeLessThanOrEqual(100);
  const times = JSON.parse(
    sh(DUT, `ucode -e 'print(map(json(require("fs").readfile("/etc/flux/history/index.json")).entries, (e) => e.ts))'`)
  ) as number[];
  expect(Math.min(...times), 'the oldest time that is left').toBeGreaterThan(oldest + 300);
  expect(times.length, 'the newest ones stay').toBeGreaterThanOrEqual(50);
  proof('HIST-04', 'more than 100 entries: the oldest go');
  const kb = Number(sh(DUT, 'du -sk /etc/flux/history').split(/\s+/)[0]);
  console.log(`HIST-04 ${count()} entries, ${kb} KB`);
  expect(kb).toBeLessThan(700);
  proof('HIST-04', 'the folder stays small');
  await openRoute(page, 'change-history');
  await main(page).getByRole('button', { name: 'Refresh' }).click();
  await items(page).first().getByRole('button', { name: 'View diff' }).click();
  await expect(items(page).first()).toContainText('FluxHIL-H5', { timeout: 30_000 });
  proof('HIST-04', 'the page opens with a full history');
});
