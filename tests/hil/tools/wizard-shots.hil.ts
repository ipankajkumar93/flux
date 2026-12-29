// Read-only: screenshots of every Setup Wizard step on one router at 320/375/1024/1440, light + dark,
// plus a sideways-overflow check. Never presses Save & Apply. Env: HIL_SHOT_IP, HIL_SHOT_TAG.
import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { GW, uciChanges } from '../lib/router';
import { signIn, openRoute, sidewaysOverflow } from '../lib/ui';

const IP = process.env.HIL_SHOT_IP ?? GW;
const TAG = process.env.HIL_SHOT_TAG ?? IP;
const OUT = `tests/hil/.results/wizard-shots/${TAG}`;
const STEPS: [string, RegExp | null][] = [['1-router', null], ['2-internet', /Next: Internet/], ['3-wifi', /Next: Wi-Fi/], ['4-summary', /Next: Review/]];

test('@shots wizard steps at 4 widths x 2 themes (read-only)', async ({ page }) => {
  test.setTimeout(600_000);
  mkdirSync(OUT, { recursive: true });
  await signIn(page, IP);
  const problems: string[] = [];
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => { localStorage.setItem('flux-theme', t); document.documentElement.setAttribute('data-theme', t); }, theme);
    for (const w of [320, 375, 1024, 1440]) {
      await page.setViewportSize({ width: w, height: 900 });
      await openRoute(page, 'overview'); // leave first: the wizard starts again at step 1
      await openRoute(page, 'setup-wizard');
      await expect(page.locator('.main').getByRole('button', { name: /Next: Internet/ })).toBeVisible({ timeout: 30_000 });
      for (const [name, next] of STEPS) {
        if (next) {
          const b = page.locator('.main').getByRole('button', { name: next });
          if (await b.isDisabled()) { problems.push(`${theme} ${w} ${name}: Next disabled`); break; }
          await b.click();
        }
        await page.waitForTimeout(300);
        const over = await sidewaysOverflow(page);
        if (over > 0) problems.push(`${theme} ${w} ${name}: ${over}px sideways`);
        await page.locator('.main').screenshot({ path: `${OUT}/${theme}-${w}-${name}.png` });
      }
    }
  }
  await page.evaluate(() => { localStorage.setItem('flux-theme', 'light'); document.documentElement.setAttribute('data-theme', 'light'); });
  console.log(`shots ${TAG}: ${problems.length ? problems.join('; ') : 'no sideways scroll, every step reachable'}`);
  expect(uciChanges(IP), 'read-only').toBe('');
  expect(problems).toEqual([]);
});
