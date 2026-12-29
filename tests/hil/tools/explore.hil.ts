// Dev aid: open a route, run optional clicks (HIL_CLICK="text1|button:Name"), dump the accessibility tree.
import { test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { signIn, openRoute } from '../lib/ui';

test('@explore', async ({ page }) => {
  const ip = process.env.HIL_DUMP_IP ?? '192.168.1.1';
  const route = process.env.HIL_ROUTE ?? 'overview';
  mkdirSync('tests/hil/.results/aria', { recursive: true });
  await signIn(page, ip);
  await openRoute(page, route);
  await page.waitForTimeout(2000);
  for (const t of (process.env.HIL_CLICK ?? '').split('|').filter(Boolean)) {
    // "button:Name" / "tab:Name" click that role by exact name; anything else is a text match.
    const m = /^(button|tab|checkbox|link|radio):(.+)$/.exec(t);
    if (m) await page.locator('.main').getByRole(m[1] as 'button', m[1] === 'radio' ? { name: new RegExp(`^${m[2]}`) } : { name: m[2], exact: true }).first().click();
    else await page.getByText(t).first().click();
    await page.waitForTimeout(1500);
  }
  await page.waitForTimeout(Number(process.env.HIL_WAIT ?? 0));
  // .main plus any open dialog (dialogs render outside .main).
  const dlg = page.getByRole('dialog');
  const extra = (await dlg.count()) ? `\n# dialog\n${await dlg.first().ariaSnapshot()}` : '';
  writeFileSync(`tests/hil/.results/aria/explore.yaml`, (await page.locator('.main').ariaSnapshot()) + extra);
  await page.screenshot({ path: 'tests/hil/.results/aria/explore.png' });
});
