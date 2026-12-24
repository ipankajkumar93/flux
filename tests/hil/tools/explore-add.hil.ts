// Dev aid: open Beacons > Ready to add > Add... on the Gateway and dump the dialog (no confirm).
import { test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { signIn, openRoute } from '../lib/ui';

test('@exploreadd', async ({ page }) => {
  await signIn(page, '192.168.1.1');
  await openRoute(page, 'beacons');
  await page.waitForTimeout(3000);
  await page.locator('.main').getByRole('button', { name: /^Add(\.\.\.|…)$/ }).first().click();
  await page.waitForTimeout(2500);
  writeFileSync('tests/hil/.results/aria/add-2.yaml', await page.locator('body').ariaSnapshot());
  await page.screenshot({ path: 'tests/hil/.results/aria/add-2.png' });
});
