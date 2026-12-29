// Debug only (not a matrix row): what Usage History shows on R1 now.
import { test } from '@playwright/test';
import { GW } from '../lib/router';
import { signIn, openRoute } from '../lib/ui';
test('@dbg-usage-now Usage History state', async ({ page }) => {
  await signIn(page, GW);
  await openRoute(page, 'usage-history');
  await page.waitForTimeout(4000);
  console.log(`DBG usage: ${(await page.locator('.main').innerText()).replace(/\s+/g, ' ').slice(0, 400)}`);
});
