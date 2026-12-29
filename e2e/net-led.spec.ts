// LED Config > Internet status light: a colour for each state, saved at once; two states never share one.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('choose colours: a taken one swaps, the choice is still there after leaving the page', async ({ page }) => {
  await signIn(page, '#led-config');
  const card = page.locator('.net-led');
  await card.getByRole('checkbox', { name: 'Internet status light' }).click({ force: true });
  await page.getByRole('dialog').getByRole('button', { name: 'Use this light' }).click();
  const nonet = card.getByLabel('No internet');
  const down = card.getByLabel('No connection');
  await expect(nonet).toHaveValue('blue');
  await expect(nonet).toBeEnabled();
  await nonet.selectOption('red');
  await expect(down).toHaveValue('blue');
  await expect(down).toBeEnabled({ timeout: 20_000 }); // saved
  await page.evaluate(() => (location.hash = 'devices'));
  await expect(page.getByRole('heading', { level: 1, name: 'Devices' })).toBeVisible();
  await page.goBack();
  await expect(nonet).toHaveValue('red');
  await expect(down).toHaveValue('blue');
  const [menu, toggle] = [await card.getByLabel('Shown as').boundingBox(), await card.locator('.toggle').boundingBox()];
  expect(toggle!.x - (menu!.x + menu!.width), 'menu left of the switch, with space between').toBeGreaterThanOrEqual(16);
  await card.getByLabel('Shown as').selectOption('blink');
  await expect(nonet).toHaveCount(0);
  await expect(card.getByText('Slow blink: no internet')).toBeVisible();
});
