// Internet > Connection & VLAN: fields by the text of their row, and Apply with the review and the countdown.
import { expect, type Locator, type Page } from '@playwright/test';
import { GW, uciChanges, waitFor } from './router';
import { keepChanges, openRoute, signIn } from './ui';

export const main = (page: Page): Locator => page.locator('.main');
export const formRow = (page: Page, label: string): Locator =>
  main(page)
    .locator('.form-row')
    .filter({ has: page.locator('.lbl', { hasText: label }) });
export const field = (page: Page, label: string): Locator => formRow(page, label).locator('input').first();
export const connectionType = (page: Page): Locator => formRow(page, 'Connection type').locator('select');
export const wanDevice = (page: Page): Locator => formRow(page, 'WAN device').locator('select');
export const applyButton = (page: Page): Locator => main(page).getByRole('button', { name: 'Apply', exact: true });
export const review = (page: Page): Locator => page.getByRole('dialog', { name: 'Review internet changes' });
export const livePanel = (page: Page): Locator =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: /^(Live WAN Status|Internet via LAN)$/ }) });

/** Opens the page with its advanced part unfolded, and makes sure that it edits the interface `iface`. */
export async function openWan(page: Page, iface = 'wan'): Promise<void> {
  await signIn(page, GW);
  await openRoute(page, 'connection-vlan');
  await expect(livePanel(page).locator('.chip.mono'), 'the interface this page edits').toHaveText(iface, {
    timeout: 30_000
  });
  await unfold(page);
}
export async function unfold(page: Page): Promise<void> {
  const more = main(page).locator('details.adv').first();
  if ((await more.getAttribute('open')) === null) await more.locator('summary').click();
}
export async function reloadWan(page: Page): Promise<void> {
  await page.reload();
  await openWan(page);
}
/** Apply -> review -> countdown -> Keep. Returns what the review showed. */
export async function applyWan(page: Page): Promise<string> {
  await applyButton(page).click();
  await expect(review(page)).toBeVisible({ timeout: 15_000 });
  const text = await review(page).innerText();
  await review(page).getByRole('button', { name: 'Apply with rollback timer' }).click();
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(GW) === '', 30_000), 'nothing left staged').toBe(true);
  return text;
}
/** The text of the ? next to a row's label. */
export async function helpText(page: Page, label: string): Promise<string> {
  const q = formRow(page, label).first().getByRole('button', { name: 'Help' }).first();
  await q.click();
  const tip = page.getByRole('tooltip');
  await expect(tip).toBeVisible();
  const text = await tip.innerText();
  await page.keyboard.press('Escape');
  await expect(tip).toHaveCount(0);
  return text;
}
