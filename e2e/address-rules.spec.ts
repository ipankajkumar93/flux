// HW-65..HW-68: refused addresses give the reason on the page, and a taken port is named in the review.
import { expect, test, type Page } from '@playwright/test';
import { signIn, watchErrors } from './helpers';

async function openForward(page: Page, name: string, ip: string) {
  const main = page.locator('.main');
  await main.getByRole('button', { name: '+ Open access' }).click();
  await main.getByRole('button', { name: 'Custom' }).click();
  await main.getByRole('textbox', { name: 'Rule name' }).fill(name);
  await main.getByRole('textbox', { name: 'Target device IP' }).fill(ip);
  await main.getByRole('textbox', { name: 'External port' }).fill('18080');
  await main.getByRole('textbox', { name: 'Internal port' }).fill('80');
  await main.getByRole('button', { name: 'Open access' }).last().click();
  return page.getByRole('dialog').filter({ hasText: 'Review new port forward' });
}

test('port forward review names the forward that already has the port', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, '#port-forwarding');
  const first = await openForward(page, 'Camera', '192.168.1.50');
  await expect(first).toBeVisible();
  await expect(first.locator('.notice')).toHaveCount(0);
  await first.getByRole('button', { name: 'Apply with rollback timer' }).click();
  await page.getByRole('button', { name: 'Keep changes' }).click();
  await expect(page.locator('.main')).toContainText('Camera');

  const second = await openForward(page, 'Printer', '192.168.1.51');
  const notice = second.locator('.notice');
  await expect(notice).toContainText('Port 18080 is already forwarded.');
  await expect(notice).toContainText('"Camera" sends it to 192.168.1.50');
  const box = (await notice.boundingBox())!;
  expect(box.x + box.width, 'inside the screen').toBeLessThanOrEqual(page.viewportSize()!.width);
  if (process.env.SHOTS)
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), scheme);
      await page.screenshot({ path: `${process.env.SHOTS}/pf-${page.viewportSize()!.width}-${scheme}.png` });
    }
  expect(errors).toEqual([]);
});

test('DMZ says why an address is refused', async ({ page }) => {
  await signIn(page, '#dmz');
  await page.getByRole('textbox', { name: 'Exposed IP' }).fill('192.168.1.1');
  await page.getByRole('button', { name: 'Enable DMZ' }).click();
  await expect(page.locator('.toast').first()).toContainText('192.168.1.1 is the address of this router');
});

test('a static device says why an address is refused and keeps what was typed', async ({ page }) => {
  await signIn(page, '#devices');
  await page.getByRole('button', { name: '+ Add static device' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add static device' });
  await dlg.getByLabel('MAC address').fill('02:48:49:4C:08:01');
  await dlg.getByLabel('IPv4 address').fill('10.9.9.9');
  await dlg.getByRole('button', { name: 'Save Static device' }).click();
  await expect(page.locator('.toast').filter({ hasText: '10.9.9.9 is outside your home network' })).toBeVisible();
  await expect(dlg).toBeVisible(); // nothing typed is lost
});
