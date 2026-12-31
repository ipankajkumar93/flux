// Addresses and aliases that cannot work are refused with the reason, before the review (WAN-05, WAN-06, LAN-03, DNS-02).
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const main = (page: Page) => page.locator('.main');
const field = (page: Page, label: string) =>
  main(page)
    .locator('.form-row')
    .filter({ has: page.locator('.lbl', { hasText: label }) })
    .locator('input')
    .first();
async function refused(page: Page, text: RegExp) {
  await expect(page.locator('.toast').filter({ hasText: text }).first()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 15_000 });
}

test('a static WAN address', async ({ page }) => {
  await signIn(page, '#connection-vlan');
  await main(page).locator('.form-row').filter({ hasText: 'Connection type' }).locator('select').selectOption('static');
  const apply = async (ip: string, gateway: string) => {
    await field(page, 'IP address').fill(ip);
    await field(page, 'Subnet mask').fill('255.255.255.0');
    await field(page, 'Gateway address').fill(gateway);
    await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  };
  await apply('203.0.113.42', '198.51.100.1');
  await refused(page, /not a device address in 203\.0\.113\.0\/24/);
  await apply('192.168.1.50', '192.168.1.254');
  await refused(page, /overlaps .*lan/);
  await apply('203.0.113.42', '203.0.113.1');
  await expect(page.getByRole('dialog', { name: 'Review internet changes' })).toBeVisible();
});
test('the router address', async ({ page }) => {
  await signIn(page, '#local-network');
  const apply = async (ip: string) => {
    await field(page, 'Router address').fill(ip);
    await main(page).getByRole('button', { name: 'Apply', exact: true }).first().click();
  };
  await apply('192.168.1.255');
  await refused(page, /broadcast address/);
  await apply('127.0.0.1');
  await refused(page, /cannot be the address of a router/);
});
test('an alias that would stop the DNS server', async ({ page }) => {
  await signIn(page, '#local-network/dns-local-names');
  const add = async (alias: string, target: string) => {
    await main(page).getByRole('textbox', { name: 'Alias name', exact: true }).fill(alias);
    await main(page).getByRole('textbox', { name: 'Points to hostname', exact: true }).fill(target);
    await main(page).getByRole('button', { name: 'Add alias' }).click();
  };
  await add('same.lan', 'same.lan');
  await refused(page, /point back to itself/);
  await add('one.lan', 'two.lan');
  await expect(main(page).getByRole('button', { name: 'Remove one.lan' })).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 15_000 });
  await add('two.lan', 'one.lan');
  await refused(page, /point back to itself/);
  await add('ONE.lan', 'three.lan');
  await refused(page, /already exists/);
});
