// Tabs inside a page are in the address: Back, Forward and reload return to the exact view.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const hash = (page: Page) => page.evaluate(() => location.hash);
const active = (page: Page, strip: string) => page.locator(strip).first().locator('button.active');
const INNER = '.main .page-head ~ [role="tablist"], .main .page-head ~ * [role="tablist"]';

test('Main Wi-Fi: Back returns to the band that was open', async ({ page }) => {
  await signIn(page, '#main-wi-fi');
  await page.getByRole('tab', { name: '2.4 GHz' }).click();
  expect(await hash(page)).toBe('#wi-fi-mesh/main-wi-fi/2.4ghz');
  await page.getByRole('tab', { name: 'Guest Wi-Fi' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Guest Wi-Fi' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('tab', { name: '2.4 GHz' })).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expect(page.getByRole('tab', { name: 'Unified Wi-Fi' })).toHaveAttribute('aria-selected', 'true');
  await page.goForward();
  await expect(page.getByRole('tab', { name: '2.4 GHz' })).toHaveAttribute('aria-selected', 'true');
});

// Access Map is not here: the demo router has one zone, so there is nothing to switch to.
const PAGES = [
  'local-network',
  'main-wi-fi',
  'wireguard-openvpn',
  'services-tasks',
  'system-log',
  'parental-controls',
  'channel-scanner',
  'devices',
  'usage-history',
  'diagnostics',
  'setup-wizard',
  'live-monitor'
];
test('every page: a tab has its own address, Back and Forward follow it', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page);
  let checked = 0;
  for (const id of PAGES) {
    await page.evaluate((h) => (location.hash = h), id);
    await expect(page.locator('.main h1').first(), id).toBeVisible();
    const strip = page.locator(INNER).first();
    await expect(strip.locator('button').nth(1), id).toBeVisible({ timeout: 15_000 });
    await expect(strip.locator('button.active'), id).toHaveCount(1);
    const first = await active(page, INNER).innerText();
    const start = await hash(page);
    await active(page, INNER).click();
    expect(await hash(page), `${id}: clicking the open tab is no step`).toBe(start);
    const other = strip.locator('button:not(.active):not([disabled])').first();
    const second = await other.innerText();
    await other.click();
    await expect(active(page, INNER), id).toHaveText(second);
    expect(await hash(page), id).not.toBe(start);
    await page.goBack();
    await expect(active(page, INNER), `${id} back`).toHaveText(first);
    await page.goForward();
    await expect(active(page, INNER), `${id} forward`).toHaveText(second);
    checked++;
  }
  expect(checked).toBe(PAGES.length);
});

test('VPN: the server type is remembered below its section', async ({ page }) => {
  await signIn(page, '#wireguard-openvpn');
  await page.getByRole('tab', { name: 'OpenVPN', exact: true }).click();
  await page.getByRole('tab', { name: 'VPN Routing' }).click();
  await page.goBack();
  await expect(page.getByRole('tab', { name: 'OpenVPN', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('Beacons: Back walks out of the tabs of a router and then to the list', async ({ page }) => {
  await signIn(page, '#beacons');
  await page
    .getByRole('button', { name: /^Manage/ })
    .first()
    .click();
  const tabs = page.locator('.ap-tabs button');
  const form = page.locator('form.asi');
  await expect(tabs.first().or(form)).toBeVisible();
  if (!(await tabs.first().isVisible())) await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  await tabs.filter({ hasText: 'Clients' }).click();
  expect(await hash(page)).toMatch(/^#beacons\/[\d.]+\/clients$/);
  await tabs.filter({ hasText: /Radio Tuning|Wi-Fi/ }).click();
  await page.goBack();
  await expect(page.locator('.ap-tabs button.active')).toHaveText('Clients');
  await page.goBack();
  await expect(page.locator('.ap-tabs button.active')).toHaveText('Overview');
  await page.goBack();
  await expect(tabs.first()).toBeHidden();
  await page.goForward();
  await expect(page.locator('.ap-tabs button.active')).toHaveText('Overview');
});

test('Local Network: Back with unsaved edits asks before leaving the tab', async ({ page }) => {
  await signIn(page, '#local-network');
  await page.getByRole('tab', { name: /^Interfaces/ }).click();
  await page.getByRole('tab', { name: 'IP & DHCP' }).click();
  await page
    .getByLabel(/Hand out addresses/)
    .or(page.locator('.main .toggle input'))
    .first()
    .click({ force: true });
  await page.goBack();
  const dialog = page.getByRole('dialog', { name: 'Unsaved changes' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('tab', { name: /^Interfaces/ })).toHaveAttribute('aria-selected', 'true');
});

test('the address opens on the exact tab, and an empty one becomes Overview', async ({ page }) => {
  await signIn(page);
  await expect.poll(() => hash(page)).toBe('#overview');
  await signIn(page, '?again#local-network/active-leases');
  await expect(page.getByRole('tab', { name: /^Active Leases/ })).toHaveAttribute('aria-selected', 'true');
});

test('a search result is one step, however many tabs it opens', async ({ page }) => {
  await signIn(page, '#overview');
  await page.keyboard.press('Control+k');
  await page.locator('.cmd-in input').fill('DNS & Local Names');
  await page.locator('.cmd-item').filter({ hasText: 'DNS & Local Names' }).first().click();
  await expect.poll(() => hash(page)).toMatch(/^#local-network\/dns-local-names/);
  await page.goBack();
  await expect.poll(() => hash(page)).toBe('#overview');
});
