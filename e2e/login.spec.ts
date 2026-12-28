// U-LOGIN: the sign-in page itself, before signing in.
import { expect, test } from '@playwright/test';

test('login: the password hint is readable in full and tied to the field', async ({ page }) => {
  await page.goto('/');
  const hint = page.locator('#p-hint');
  await expect(hint).toHaveText('Leave empty if no password is set');
  await expect(page.locator('#p')).toHaveAttribute('aria-describedby', 'p-hint');
  expect(await hint.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // The hint stays tied to the field when the password is shown.
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(page.locator('#p')).toHaveAttribute('aria-describedby', 'p-hint');
});

test('login: phones get a 44 px theme button and no Enter hint', async ({ page, isMobile }) => {
  await page.goto('/');
  await expect(page.locator('.auth-foot')).toContainText(/Flux \d/);
  await expect(page.locator('.auth-enter')).toBeVisible({ visible: !isMobile });
  const box = await page.locator('.auth-theme').boundingBox();
  if (isMobile) expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
});

test('login: over plain HTTP a notice warns and links to HTTPS', async ({ page, baseURL, isMobile }) => {
  // Loopback counts as safe, so the demo is served under a router-like name.
  await page.route('http://router.test/**', async (route) => {
    const url = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `${baseURL}${url.pathname}` }) });
  });
  await page.goto('http://router.test/');
  const notice = page.locator('.auth-card .notice');
  await expect(notice).toContainText('This page is not encrypted');
  await expect(notice.getByRole('link', { name: 'Try HTTPS' })).toHaveAttribute('href', 'https://router.test/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // With the notice the card is at its tallest: on a short phone it must not cover the theme button.
  if (isMobile) await page.setViewportSize({ width: page.viewportSize()?.width ?? 320, height: 568 });
  await page.getByRole('button', { name: /Switch to (dark|light) theme/ }).click({ timeout: 3000 });
});
