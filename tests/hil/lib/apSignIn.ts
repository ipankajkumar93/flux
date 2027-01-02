// From the Gateway's Flux: sign in to the access point R2 with the Gateway's password, as a person does once per browser.
import { expect, type Page } from '@playwright/test';
import { AP } from './router';
import { openRoute, useGatewayPassword } from './ui';

export async function signInToAp(page: Page): Promise<void> {
  await openRoute(page, 'beacons');
  const row = page.locator('.main tr').filter({ hasText: new RegExp(`(?<!\\d)${AP.replace(/\./g, '\\.')}(?!\\d)`) });
  await expect(row).toContainText(/(Adopted|Monitored) AP/, { timeout: 90_000 });
  await row.getByRole('button', { name: 'Manage' }).click();
  if (await useGatewayPassword(page, 15_000))
    await expect(page.locator('form.asi')).toHaveCount(0, { timeout: 60_000 });
}
