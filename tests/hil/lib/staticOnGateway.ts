// HW-50 / HW-57: on an AP whose own DHCP is off (Adopted AP, or a Monitored AP with dhcp.lan.ignore=1)
// Devices offers no static-address actions and links to the Gateway instead.
import { expect, type Locator, type Page } from '@playwright/test';

const esc = (ip: string) => ip.replace(/\./g, '\\.');

/** No "+ Add static device", Reserve, Static IP field or Delete static IP in `scope`; the Gateway link is there. */
export async function expectStaticOnGateway(page: Page, gatewayIp: string, scope: Locator = page.locator('.main')): Promise<void> {
  await expect(scope.getByRole('button', { name: '+ Add static device' }), 'no Add static device').toHaveCount(0);
  await expect(scope.getByRole('button', { name: /^Reserve \d/ }), 'no Reserve').toHaveCount(0);
  await expect(scope.getByRole('textbox', { name: /^Static IP address/ }), 'no Static IP field').toHaveCount(0);
  await expect(scope.getByRole('button', { name: 'Delete static IP' }), 'no Delete static IP').toHaveCount(0);
  const link = scope.getByRole('link', { name: new RegExp(`Static addresses are set on the Gateway \\(${esc(gatewayIp)}\\)`) }).first();
  await expect(link, 'Gateway link shown').toBeVisible();
  expect(await link.getAttribute('href'), 'the link opens the Gateway').toMatch(new RegExp(`^https?://${esc(gatewayIp)}(/|$)`));
}
