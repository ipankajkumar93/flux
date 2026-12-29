// Device drawer and port details: labels and values in two straight columns, nothing past the edge.
import { expect, test, type Locator } from '@playwright/test';
import { signIn } from './helpers';

async function straight(box: Locator): Promise<void> {
  await expect(box.locator('.facts dd').first()).toBeVisible();
  const r = await box.locator('.facts').evaluate((f) => {
    const x = (s: string) => new Set([...f.querySelectorAll(s)].map((e) => Math.round(e.getBoundingClientRect().left)));
    return { dt: x('dt').size, dd: x('dd').size, over: f.scrollWidth - f.clientWidth };
  });
  expect(r).toEqual({ dt: 1, dd: 1, over: 0 });
}

test('device drawer rows line up', async ({ page }) => {
  await signIn(page, '#devices');
  await page.locator('.main').getByText("Krish's iPhone 15", { exact: true }).first().click();
  const drawer = page.getByRole('dialog').first();
  await straight(drawer);
  await expect(drawer.locator('dt', { hasText: 'IP address' }).locator('+ dd')).toHaveText('192.168.1.102');
});

test('port details rows line up', async ({ page }) => {
  await signIn(page, '#overview');
  await page
    .locator('.port-lbl')
    .filter({ hasText: /lan ?1/i })
    .first()
    .click();
  await straight(page.locator('.port-detail'));
});

test('a single-band Wi-Fi card names the address rows like the other cards', async ({ page }) => {
  await signIn(page, '#main-wi-fi');
  await page.getByRole('tab', { name: '2.4 GHz', exact: true }).click();
  const row = page.locator('.form-row').filter({ hasText: 'IP & DHCP range' }).first();
  await straight(row);
  await expect(row.locator('dt')).toHaveText(['Router address', 'Subnet', 'DHCP pool']);
});
