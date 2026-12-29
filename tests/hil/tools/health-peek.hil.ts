// Read-only: list Config Health findings on the Gateway (used to plan A9). Writes nothing.
import { test, expect } from '@playwright/test';
import { GW, configSnapshot, changedConfigs } from '../lib/router';
import { signIn, openRoute } from '../lib/ui';

test('@peek health findings', async ({ page }) => {
  test.setTimeout(240_000);
  const before = configSnapshot(GW);
  await signIn(page, GW);
  await openRoute(page, 'config-health');
  await page.waitForTimeout(20_000);
  console.log((await page.locator('.main').innerText()).slice(0, 4000));
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
});
