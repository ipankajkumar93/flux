// Dev aid (not a test row): dump the accessibility tree of routes on a router, to write rows against
// the real labels.  HIL_DUMP_IP=192.168.1.1 HIL_DUMP=wireless,guest npm run hil -- --grep @dump --project desktop
import { test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { signIn, openRoute } from '../lib/ui';

const ip = process.env.HIL_DUMP_IP ?? '192.168.1.1';
const routes = (process.env.HIL_DUMP ?? '').split(',').filter(Boolean);

test('@dump aria snapshots', async ({ page }) => {
  test.skip(!routes.length, 'set HIL_DUMP');
  mkdirSync('tests/hil/.results/aria', { recursive: true });
  await signIn(page, ip);
  for (const id of routes) {
    await openRoute(page, id);
    await page.waitForTimeout(2500);
    writeFileSync(`tests/hil/.results/aria/${ip}-${id}.yaml`, await page.locator('.main').ariaSnapshot());
  }
});
