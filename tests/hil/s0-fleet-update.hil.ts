// UPD1 (Gateway R1 + Adopted AP R2): Software → Flux updates → both routers in one go, against the live feed.
// Needs an older Flux from the release packages on both routers. Putting them back: one router at a time,
// `apk add --simulate` first (stop if it removes anything), then `apk add <files>` and
// `apk add flux flux-full flux-mesh`. Never write /etc/apk/world through a pipe and never run a bare
// `apk add`: that emptied both routers on 2026-12-26. User bug 2026-12-26: the AP updated, the Gateway was held back and the AP kept its old status.
import { expect, test } from '@playwright/test';
import { AP, GW, sh, trySh, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

const flux = (ip: string) =>
  (
    trySh(ip, "apk list -I 2>/dev/null | sed -n 's/^\\(flux[a-z-]*\\)-\\([0-9][^ ]*\\) .*/\\1=\\2/p' | sort") ?? ''
  ).split('\n');

test('@updflux UPD1 Update Flux on the Adopted AP and the Gateway together', async ({ page }) => {
  test.setTimeout(600_000);
  const available = Object.fromEntries(
    [GW, AP].map((ip) => [
      ip,
      sh(ip, 'apk update >/dev/null 2>&1; apk list --upgradable 2>/dev/null | grep -c "^flux"; true').trim()
    ])
  );
  test.skip(
    Object.values(available).some((n) => n === '0'),
    'no newer Flux in the feed'
  );
  console.log(`UPD1 before: R1 ${flux(GW)} | R2 ${flux(AP)}`);

  await signIn(page, GW);
  await openRoute(page, 'software');
  const update = page.locator('.main').getByRole('button', { name: 'Update All Selected (2)' });
  await expect(update, 'both routers are offered the update').toBeVisible({ timeout: 90_000 });
  await update.click();
  // The AP asks for its password first when this browser has not signed in to it yet.
  const signInBtn = page.getByRole('dialog').getByRole('button', { name: 'Sign in & Continue' });
  const now = page.getByRole('dialog').getByRole('button', { name: 'Update Now' });
  await expect(signInBtn.or(now).first()).toBeVisible({ timeout: 20_000 });
  if (await signInBtn.isVisible()) await signInBtn.click();
  await now.click({ timeout: 60_000 });

  const both = await waitFor(
    () => [GW, AP].every((ip) => flux(ip).filter((l) => /=0\.3\.0-/.test(l)).length === 0),
    300_000,
    5_000
  );
  console.log(`UPD1 after: R1 ${flux(GW)} | R2 ${flux(AP)}`);
  expect(both, 'every Flux package is new on both routers after one click').toBe(true);

  // The page reloads itself into the new version; the saved AP status must already be right.
  await page.waitForTimeout(8_000);
  const cache = await page.evaluate(() => localStorage.getItem('flux-fleet-updates-v1'));
  const saved = (
    JSON.parse(cache ?? '{}') as Record<string, { check: { items: unknown[]; installed: { version: string }[] } }>
  )[AP];
  console.log(`UPD1 saved AP status: ${JSON.stringify(saved?.check)}`);
  expect(saved?.check.items, 'the AP reads "Up to date" without a forced check').toEqual([]);
});
