// Phase 7 coverage inventory: on a real router, open every route, then click every in-page tab /
// sub-tab (tablist buttons and role=tab, two levels deep) and record each screen with the action
// controls it offers. READ-ONLY: it clicks only tabs, never Apply/Save/Add/Delete/etc.
// Output: tests/hil/.results/inventory-<ip>.json. Run: HIL_INV_IP=192.168.1.1 npm run hil -- --grep @inventory --project desktop
import { test, expect, type Page, type Locator } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { signIn, openRoute, watchErrors } from '../lib/ui';
import { configSnapshot, changedConfigs, uciChanges } from '../lib/router';
import { ALL_ROUTES } from '../lib/routes';

interface Screen { path: string; actions: string[]; errors: string[] }
// Write-like button names (used when classifying the saved controls).
export const ACTION = /^(Apply|Save|Add|Create|Delete|Remove|Enable|Disable|Install|Uninstall|Upgrade|Update|Reboot|Restart|Start|Stop|Block|Unblock|Pause|Resume|Run|Scan|Test|Sync|Join|Leave|Make|Restore|Backup|Download|Upload|Generate|Rotate|Reset|Revert|Keep|Set|Connect|Disconnect|Flash|Clear|Import|Export|Prepare|Upgrade|Switch|Turn|Allow|Deny|Forget|Rename|Edit|Copy|Renew|Release|Wake)\b/i;

/** Lazy screens and plugins render after their data loads: wait until the control count holds still. */
async function settle(page: Page) {
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  const count = () => page.locator('.main').locator('button, input, select, textarea').count().catch(() => 0);
  let last = -1;
  let same = 0;
  for (let i = 0; i < 30 && same < 3; i++) {
    const n = await count();
    same = n === last ? same + 1 : 0;
    last = n;
    await page.waitForTimeout(500);
  }
  // Advanced sections are collapsed <details>: open them (no router effect) so their controls count.
  await page.locator('.main details:not([open])').evaluateAll((ds) => ds.forEach((d) => ((d as HTMLDetailsElement).open = true))).catch(() => {});
  await page.waitForTimeout(400);
}

async function tabsIn(page: Page): Promise<Locator[]> {
  const main = page.locator('.main');
  const sel = main.locator('[role="tablist"] button:visible, [role="tablist"] [role="tab"]:visible, [role="tab"]:visible');
  const n = await sel.count();
  const out: Locator[] = [];
  for (let i = 0; i < n; i++) out.push(sel.nth(i));
  return out;
}

/** Every visible control in .main as "kind:name" (button, link, checkbox, radio, select, text field). */
async function actionsIn(page: Page): Promise<string[]> {
  const names = await page.locator('.main').locator('button:visible, a.btn:visible, input:visible, select:visible, textarea:visible, input[type=checkbox], input[type=radio]')
    .evaluateAll((els) => els.map((e, i) => {
      const el = e as HTMLInputElement;
      const kind = el.tagName === 'INPUT' ? (el.type === 'checkbox' || el.type === 'radio' ? el.type : 'field') : el.tagName === 'SELECT' ? 'select' : el.tagName === 'TEXTAREA' ? 'field' : el.tagName === 'A' ? 'link' : 'button';
      const lbl = el.labels?.[0]?.innerText || '';
      // Accessible-name sources (approximation of the browser's computation, enough to flag gaps).
      const named = Boolean(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || lbl.trim() ||
        ((el.tagName === 'BUTTON' || el.tagName === 'A') && (el.innerText.trim() || el.getAttribute('title'))));
      if (!named && el.type !== 'hidden') {
        // Where it is: placeholder, else the nearest text around it (to find it in the source).
        const near = (el.closest('.form-row, .gc-top, .panel-h, tr, li, .card, .panel')?.textContent || '').replace(/\s+/g, ' ').trim();
        el.setAttribute('data-hil-unnamed', String(i));
        return `${kind}:?unnamed(${(el.getAttribute('placeholder') || near).slice(0, 60)})`;
      }
      const name = (el.getAttribute('aria-label') || (el.tagName === 'BUTTON' || el.tagName === 'A' ? el.innerText : '') || lbl || el.getAttribute('placeholder') || el.getAttribute('title') || el.name || '').trim().replace(/\s+/g, ' ');
      return `${kind}:${name.slice(0, 80)}`;
    }));
  // Second opinion on each flagged control from the browser's real accessible-name computation
  // (aria-label on a wrapping <label>, placeholder fallback…): only true gaps stay "?unnamed"; a
  // placeholder-only name is kept but marked, since it disappears once the field has a value.
  const flagged = page.locator('.main [data-hil-unnamed]');
  for (const el of await flagged.all()) {
    const i = Number(await el.getAttribute('data-hil-unnamed'));
    const snap = await el.ariaSnapshot({ timeout: 2000 }).catch(() => '');
    const real = snap.match(/^- \w+ "((?:[^"\\]|\\.)+)"/)?.[1];
    const ph = await el.getAttribute('placeholder');
    if (real) names[i] = `${names[i]!.split(':')[0]}:${real === ph ? `?placeholder-only(${real})` : real}`.slice(0, 120);
  }
  await flagged.evaluateAll((els) => els.forEach((e) => e.removeAttribute('data-hil-unnamed'))).catch(() => {});
  return [...new Set(names.filter((n) => !n.endsWith(':')))];
}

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
