// Guest and IoT pages name the access points that do not carry the network (HW-101); IoT explains searching (HW-103).
import { expect, test } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

for (const [route, name] of [
  ['guest-wi-fi', 'Guest Wi-Fi'],
  ['iot-wi-fi', 'IoT Wi-Fi']
] as const)
  test(`${name}: says which access points do not broadcast it`, async ({ page }, info) => {
    await signIn(page, `#${route}`);
    const main = page.locator('.main');
    const create = main.getByRole('button', { name: /^Create (guest network|IoT Wi-Fi)$/ });
    const note = main.locator('.notice', { hasText: `${name} is on this router only.` });
    await expect(create.or(note).first()).toBeVisible({ timeout: 20_000 });
    if (await create.isVisible()) {
      await create.click();
      await page.getByRole('button', { name: /^Keep changes/ }).click({ timeout: 60_000 });
    }
    await expect(note).toContainText('garage-ap');
    await expect(note).toContainText('office-beacon');
    if (route === 'iot-wi-fi') await expect(main).toContainText('Casting, AirPlay and printer search');
    expect(await cardOverflow(page)).toEqual([]);
    if (process.env.SHOT_DIR)
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        await page.waitForTimeout(800); // the colours fade over
        await page.screenshot({
          path: `${process.env.SHOT_DIR}/${route}-${info.project.name}-${theme}.png`,
          fullPage: true
        });
      }
  });
