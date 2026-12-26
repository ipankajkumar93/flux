// Wireless Backhaul: from Beacons to the card, set up an access point, and the one without a cable stays.
import { test, expect } from '@playwright/test';
import { cardOverflow, signIn, squeezed, watchErrors } from './helpers';

test('Wireless Backhaul: found from Beacons, set up, removed, refused without a cable', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = watchErrors(page);
  // The demo's access points, confirmed once: signed in with the Gateway's password.
  await page.addInitScript(() =>
    sessionStorage.setItem('flux-beacon-trusted', JSON.stringify(['192.168.1.2', '192.168.1.3', '192.168.1.5']))
  );
  await signIn(page, '#beacons');
  await page.getByRole('button', { name: 'Wireless Backhaul' }).click();
  const card = page.locator('.bh-panel');
  await expect(card.locator('.bh-row').first()).toBeVisible();
  await expect(card).toBeInViewport();
  const row = (name: string) => card.locator('.bh-row', { hasText: name });

  await row('office-beacon').getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Set up' }).click();
  await expect(row('office-beacon')).toContainText('Testing without the cable');
  await expect(row('office-beacon')).toContainText('link to Gateway is ready', { timeout: 30_000 });
  expect([...(await cardOverflow(page)), ...(await squeezed(page))]).toEqual([]);

  await row('office-beacon').getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(row('office-beacon')).toContainText('Network cable only', { timeout: 30_000 });

  await expect(row('loft-ap')).toContainText('5 GHz link to Gateway');
  await row('loft-ap').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('connected over Wi-Fi only')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(errors).toEqual([]);
});
