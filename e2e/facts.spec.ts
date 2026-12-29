// Review dialogs: what changes in one value column, and buttons whose words stay inside them on a phone.
import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

test('review internet changes: rows line up and the buttons hold their words', async ({ page }) => {
  await signIn(page, '#connection-vlan');
  const main = page.locator('.main');
  await main.locator('select').first().selectOption('pppoe');
  await main
    .getByLabel(/Username/i)
    .first()
    .fill('user@isp.example');
  await main
    .getByLabel(/^(PPPoE )?Password/i)
    .first()
    .fill('secret123');
  await main
    .getByRole('button', { name: /Review|Save|Apply/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog').filter({ has: page.locator('.facts') });
  await expect(dialog.locator('dt')).toHaveCount(3);
  await expect(dialog).not.toContainText('secret123');
  const lefts = await dialog
    .locator('dd')
    .evaluateAll((all) => all.map((d) => Math.round(d.getBoundingClientRect().left)));
  expect(new Set(lefts).size).toBe(1);
  const spill = await dialog
    .locator('.btn')
    .evaluateAll((all) => all.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent));
  expect(spill).toEqual([]);
});
