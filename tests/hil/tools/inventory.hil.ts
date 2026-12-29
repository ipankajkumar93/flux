// Phase 7 coverage inventory: on a real router, open every route, then click every in-page tab /
// sub-tab (tablist buttons and role=tab, two levels deep) and record each screen with the action
// controls it offers. READ-ONLY: it clicks only tabs, never Apply/Save/Add/Delete/etc.
// Output: tests/hil/.results/inventory-<ip>.json. Run: HIL_INV_IP=192.168.1.1 npm run hil -- --grep @inventory --project desktop
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { signIn, openRoute, watchErrors } from '../lib/ui';
import { configSnapshot, changedConfigs, uciChanges } from '../lib/router';
import { ALL_ROUTES } from '../lib/routes';
import { actionsIn, settle, tabsIn } from '../lib/crawl';

interface Screen { path: string; actions: string[]; errors: string[] }
// Write-like button names (used when classifying the saved controls).
export const ACTION = /^(Apply|Save|Add|Create|Delete|Remove|Enable|Disable|Install|Uninstall|Upgrade|Update|Reboot|Restart|Start|Stop|Block|Unblock|Pause|Resume|Run|Scan|Test|Sync|Join|Leave|Make|Restore|Backup|Download|Upload|Generate|Rotate|Reset|Revert|Keep|Set|Connect|Disconnect|Flash|Clear|Import|Export|Prepare|Upgrade|Switch|Turn|Allow|Deny|Forget|Rename|Edit|Copy|Renew|Release|Wake)\b/i;

test('@inventory', async ({ page }) => {
  test.setTimeout(3_600_000);
  const ip = process.env.HIL_INV_IP ?? '192.168.1.1';
  const stage = process.env.HIL_INV_STAGE ?? ip;
  const before = configSnapshot(ip);
  const errors = watchErrors(page);
  await signIn(page, ip);
  const screens: Screen[] = [];
  const record = async (path: string, mark: number) => {
    // Every control name is kept; classification (write action or not) happens when reading the file.
    screens.push({ path, actions: await actionsIn(page), errors: errors.slice(mark) });
  };
  for (const id of ALL_ROUTES) {
    let mark = errors.length;
    await openRoute(page, id);
    await settle(page);
    await record(`#${id}`, mark);
    const top = await tabsIn(page);
    const topNames = await Promise.all(top.map((t) => t.innerText().then((s) => s.trim().replace(/\s+/g, ' '))));
    for (let i = 0; i < topNames.length; i++) {
      const name = topNames[i];
      if (!name) continue;
      // Re-find by name each time: the DOM re-renders after a click.
      const t = page.locator('.main').getByRole('tab', { name, exact: true }).or(page.locator('.main [role="tablist"] button').filter({ hasText: name })).first();
      if (!(await t.isVisible().catch(() => false))) continue;
      mark = errors.length;
      await t.click().catch(() => {});
      await settle(page);
      await record(`#${id} > ${name}`, mark);
      const sub = await tabsIn(page);
      const subNames = (await Promise.all(sub.map((s) => s.innerText().then((x) => x.trim().replace(/\s+/g, ' '))))).filter((x) => x && !topNames.includes(x));
      for (const sn of subNames) {
        const st = page.locator('.main').getByRole('tab', { name: sn, exact: true }).or(page.locator('.main [role="tablist"] button').filter({ hasText: sn })).first();
        if (!(await st.isVisible().catch(() => false))) continue;
        mark = errors.length;
        await st.click().catch(() => {});
        await settle(page);
        await record(`#${id} > ${name} > ${sn}`, mark);
      }
    }
  }
  writeFileSync(`tests/hil/.results/inventory-${stage}.json`, JSON.stringify(screens, null, 1));
  // The crawl only clicks tabs and opens <details>: prove it wrote nothing.
  expect(uciChanges(ip), 'crawl left staged UCI changes').toBe('');
  expect(changedConfigs(before, configSnapshot(ip)), 'crawl changed /etc/config').toEqual([]);
  console.log(`screens: ${screens.length}, with actions: ${screens.filter((s) => s.actions.length).length}, with errors: ${screens.filter((s) => s.errors.length).length}`);
});
