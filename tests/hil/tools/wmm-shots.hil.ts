// Read-only: screenshots of the Main Wi-Fi advanced block (WMM row) at 4 widths, light + dark. Writes nothing.
import { test, expect } from '@playwright/test';
import { GW, configSnapshot, changedConfigs } from '../lib/router';
import { signIn, openBand } from '../lib/ui';

test('@shots WMM row', async ({ page }) => {
  test.setTimeout(400_000);
  const before = configSnapshot(GW);
  const out = process.env.SHOT_DIR || '.';
  await signIn(page, GW);
  await openBand(page, '2.4 GHz');
  const adv = page.locator('.main details.adv').filter({ hasText: 'WMM' }).first();
  if (!(await adv.getAttribute('open'))) await adv.locator('summary').first().click();
  const row = page.locator('.main .form-row').filter({ hasText: 'WMM / Wi-Fi QoS' }).first();
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    for (const w of [320, 375, 1024, 1440]) {
      await page.setViewportSize({ width: w, height: 900 });
      await row.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      const box = (await row.boundingBox())!;
      await page.screenshot({ path: `${out}/wmm-${theme}-${w}.png`, clip: { x: 0, y: Math.max(0, box.y - 140), width: w, height: Math.min(360, 900) } });
      const sw = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      console.log(`shots ${theme} ${w}: overflow ${sw}px`);
    }
  }
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
});
