// Views behind a click, where phone layout bugs hid from the page sweep: every tab of Manage beacon,
// every step of the segment wizard, and the inner tabs of each page.
import { test, expect, type Page } from '@playwright/test';
import { cardOverflow, signIn, squeezed } from './helpers';

const problems = async (page: Page, where: string) =>
  [...(await cardOverflow(page)), ...(await squeezed(page))].map((o) => `${where}: ${o}`);

test('Manage beacon: every tab fits', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, '#beacons');
  const found: string[] = [];
  await page
    .getByRole('button', { name: /^Manage/ })
    .first()
    .click();
  const tabs = page.locator('.ap-tabs button');
  const form = page.locator('form.asi');
  await expect(tabs.first().or(form)).toBeVisible();
  if (!(await tabs.first().isVisible())) {
    await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  }
  await expect(tabs.first()).toBeVisible();
  const labels = await tabs.allInnerTexts();
  expect(labels.length).toBeGreaterThan(4);
  for (const label of labels) {
    await tabs.filter({ hasText: label }).first().click();
    await page.waitForTimeout(700);
    found.push(...(await problems(page, `Manage > ${label}`)));
  }
  expect(found).toEqual([]);
});

test('Segment wizard: title, steps and buttons stay whole on every step', async ({ page }) => {
  await signIn(page, '#network-segments');
  const found: string[] = [];
  await page.getByRole('button', { name: /IoT/ }).first().click();
  const dialog = page.locator('.sw-dialog');
  await expect(dialog).toBeVisible();
  for (const step of ['Purpose', 'Connect', 'Review']) {
    await page.waitForTimeout(300);
    found.push(...(await problems(page, step)));
    const sizes = await dialog.evaluate((d) =>
      ['.sw-head', '.sw-steps', '.sw-foot'].map((s) => {
        const el = d.querySelector(s)!;
        return el.scrollHeight - el.clientHeight;
      })
    );
    expect(sizes, `${step}: header, steps and footer are not clipped`).toEqual([0, 0, 0]);
    if (step === 'Review') break;
    const key = dialog.getByPlaceholder('Minimum 12 characters').first();
    if (await key.isVisible().catch(() => false)) await key.fill('Demo-Password-123');
    await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  }
  expect(found).toEqual([]);
});

const WITH_TABS = ['local-network', 'main-wi-fi', 'wireguard-openvpn', 'services-tasks', 'system-log', 'parental-controls', 'channel-scanner', 'devices', 'usage-history', 'diagnostics'];
test('inner tabs of every page fit', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  const found: string[] = [];
  for (const id of WITH_TABS) {
    await page.evaluate((h) => (location.hash = h), id);
    await expect(page.locator('.main h1').first(), id).toBeVisible();
    await page.waitForTimeout(500);
    // The last strip on the page is the page's own; a hub's strip only switches pages.
    const strip = page.locator('.main .page-head ~ .seg, .main .page-head ~ * .seg').first();
    if (!(await strip.isVisible().catch(() => false))) continue;
    const count = await strip.locator('button').count();
    for (let i = 0; i < count; i++) {
      const button = strip.locator('button').nth(i);
      if (!(await button.isVisible().catch(() => false)) || (await button.isDisabled())) continue;
      await button.click();
      await page.waitForTimeout(500);
      found.push(...(await problems(page, `#${id} tab ${i + 1}`)));
    }
  }
  expect(found).toEqual([]);
});
