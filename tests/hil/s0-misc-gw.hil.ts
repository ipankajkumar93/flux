// Small Gateway (R1) controls (A4-PRESET: s0-cron-preset):
//  PR-LINK Local Network > Ports & Routes "Manage in Network Segments ›" opens Network Segments.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { uciChanges } from './lib/router';
import { signIn, openRoute, pickTab } from './lib/ui';
import { DUT, COLUMN, rowId, expectColumn } from './lib/dut';

test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');

test(`@prlink ${rowId('PR-LINK')} Ports & Routes → Manage in Network Segments opens Network Segments`, async ({ page }) => {
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await pickTab(page, 'Ports & Routes').click();
  await main(page).getByRole('button', { name: 'Manage in Network Segments ›' }).click();
  await expect(page).toHaveURL(/#network-segments/);
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText('Network Segments');
  // Network Segments is a Gateway-only page: an Adopted AP shows the Managed by Gateway panel there.
  if (COLUMN === 'adopted') await expect(main(page)).toContainText('Managed by Gateway', { timeout: 20_000 });
  expect(uciChanges(DUT)).toBe('');
});
