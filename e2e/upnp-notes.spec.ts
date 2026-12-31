// UPnP: another router in front, secure mode off, and a new port forward for a port a program has open (FWD-04, UPNP-02, 03).
import { expect, test } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

test('UPnP says that a router is in front, and what no secure mode means', async ({ page }) => {
  await signIn(page, '?wan=192.168.0.22#upnp');
  const main = page.locator('.main');
  await expect(main).toContainText('This router is behind another router (double NAT).');
  await expect(main).not.toContainText('Without secure mode');
  await main.locator('.form-row', { hasText: 'Secure mode' }).locator('label.toggle').click();
  await expect(main).toContainText('Without secure mode every device can open ports for any other device');
  expect(await cardOverflow(page)).toEqual([]);
  if (process.env.SHOT_DIR)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${process.env.SHOT_DIR}/upnp-${test.info().project.name}-${theme}.png` });
    }
});

test('UPnP with its own internet address has no such note', async ({ page }) => {
  await signIn(page, '?wan=198.51.100.7#upnp');
  await expect(page.locator('.main')).toContainText('Active UPnP Port Mappings');
  await expect(page.locator('.main')).not.toContainText('double NAT');
});

test('A forward for a port that UPnP has open says so', async ({ page }) => {
  await signIn(page, '#port-forwarding');
  const main = page.locator('.main');
  await main.getByRole('button', { name: '+ Open access' }).click();
  await main.getByRole('button', { name: 'Custom', exact: true }).click();
  await main.getByRole('combobox', { name: 'Target device', exact: true }).selectOption('192.168.1.106');
  await main.getByRole('textbox', { name: 'External port' }).fill('3074');
  await main.getByRole('textbox', { name: 'Internal port' }).fill('3074');
  await main.getByRole('combobox', { name: 'Protocol' }).selectOption('udp');
  await main.getByRole('button', { name: 'Open access', exact: true }).last().click();
  await expect(page.getByRole('dialog')).toContainText('has port 3074 open through UPnP');
  await expect(page.getByRole('dialog')).toContainText('leads to the device you chose instead');
});
