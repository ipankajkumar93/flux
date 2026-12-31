// User, 2026-12-30: every Wi-Fi page lists only its own networks; on an Adopted AP read-only, under "Managed by Gateway".
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

const main = (page: Page) => page.locator('.main');
const goTo = async (page: Page, hash: string) => {
  await page.evaluate((h) => (location.hash = h), hash);
  await expect(main(page).locator('h1').first()).toBeVisible();
};
async function shots(page: Page, name: string): Promise<void> {
  if (!process.env.SHOT_DIR) return;
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${process.env.SHOT_DIR}/own-${name}-${test.info().project.name}-${theme}.png` });
  }
}

test('Gateway: a new guest network is on the Guest page, not under Main Wi-Fi', async ({ page }) => {
  await signIn(page, '#guest-wi-fi');
  await main(page).getByRole('button', { name: 'Create guest network' }).click();
  await page.getByRole('button', { name: /^Keep changes/ }).click({ timeout: 30_000 });
  const field = main(page).getByRole('textbox', { name: 'Network name (SSID)' }).first();
  await expect(field).toBeVisible({ timeout: 20_000 });
  const guest = await field.inputValue();
  expect(guest).not.toBe('');
  await goTo(page, 'main-wi-fi');
  await expect(main(page)).toContainText('Home-5G');
  await expect(main(page)).not.toContainText(guest);
  await shots(page, 'main');
  for (const band of ['2.4ghz', '5ghz']) {
    await goTo(page, `wi-fi-mesh/main-wi-fi/${band}`);
    const tabs = main(page).getByRole('tablist', { name: 'Wi-Fi networks (SSIDs)' }).getByRole('tab');
    await expect(tabs.first()).toBeVisible();
    for (const t of await tabs.allInnerTexts()) expect(t.trim()).not.toBe(guest);
  }
});

test('Adopted AP: Main Wi-Fi without the guest and IoT names, those on their own pages, read-only', async ({
  page
}) => {
  await signIn(page, '?meshrole=adopt#main-wi-fi');
  await expect(main(page)).toContainText('Home-5G');
  for (const name of ['Home-Guest', 'Home-IoT']) await expect(main(page)).not.toContainText(name);
  for (const [route, name, bands, state] of [
    ['guest-wi-fi', 'Home-Guest', /2\.4 GHz \+ 5 GHz/, 'On the air'],
    ['iot-wi-fi', 'Home-IoT', /2\.4 GHz/, 'Checking']
  ] as const) {
    await goTo(page, route);
    await expect(main(page)).toContainText('Managed by Gateway');
    const card = main(page).locator('.gw-nets');
    await expect(card).toContainText(name);
    await expect(card).toContainText(bands);
    await expect(card).toContainText(state);
    await expect(main(page).locator('input, select')).toHaveCount(0);
    expect(await cardOverflow(page)).toEqual([]);
    const x = async (at: number) => (await main(page).locator('.panel').nth(at).boundingBox())!.x;
    expect(await x(1), 'both cards in one line').toBeCloseTo(await x(0), 0);
    await shots(page, route);
    await card.getByRole('button', { name: 'Share QR' }).click();
    await expect(page.getByRole('dialog')).toContainText(name);
    await page.keyboard.press('Escape');
  }
});

test('Adopted AP without these networks says so', async ({ page }) => {
  await signIn(page, '?meshrole=adopt&nets=none#guest-wi-fi');
  await expect(main(page).locator('.gw-nets')).toContainText('The Gateway sends no such network to this access point.');
});

test('Wi-Fi Schedule is the tab after IoT Wi-Fi', async ({ page }) => {
  await signIn(page, '#main-wi-fi');
  const strip = page.locator('[role="tablist"]').filter({ hasText: 'IoT Wi-Fi' }).first();
  await expect(strip).toBeVisible();
  expect((await strip.innerText()).replace(/\s+/g, ' ')).toContain('Main Wi-Fi Guest Wi-Fi IoT Wi-Fi Wi-Fi Schedule');
});
