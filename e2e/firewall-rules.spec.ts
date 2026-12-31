// Firewall & Offload: what offloading takes from other features (FW-06), a rule without effect (FW-07), every field of a
// rule on a phone too (FW-02), and one name for one rule (FW-03).
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const wide = (page: Page) => page.viewportSize()!.width > 640;
const field = (page: Page, name: string) =>
  page.locator('.main').getByRole('textbox', { name, exact: true }).locator('visible=true');
const pick = (page: Page, name: string) =>
  page.locator('.main').getByRole('combobox', { name, exact: true }).locator('visible=true');
const noScroll = (page: Page) =>
  expect(
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  ).resolves.toBe(0);

async function addRule(page: Page, name: string, action: string) {
  await page.getByRole('button', { name: '+ Add rule' }).click();
  await field(page, 'Rule name').fill(name);
  await pick(page, 'Protocol').selectOption('tcp');
  await pick(page, 'Action').selectOption(action);
  await field(page, 'Source MAC').fill('02:00:00:00:00:77');
  await field(page, 'Source IP or CIDR').fill('192.168.1.77');
}
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true }).locator('visible=true').click();

test('offloading names what it breaks as soon as the switch is on', async ({ page }) => {
  await signIn(page, '#firewall-offload');
  const card = page.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Performance & Hardening' }) });
  const software = card.getByRole('checkbox', { name: 'Software Flow Offloading' });
  await software.setChecked(false, { force: true });
  await expect(card.locator('.notice')).toHaveCount(0);
  await software.setChecked(true, { force: true });
  await expect(card.locator('.notice')).toContainText('SQM is on');
  await expect(card.locator('.notice')).toContainText('Device speed limits are on');
  const hardware = card.getByRole('checkbox', { name: 'Hardware Flow Offloading' });
  await hardware.setChecked(false, { force: true });
  await expect(card.locator('.notice')).not.toContainText('A VPN is set up');
  await hardware.setChecked(true, { force: true });
  await expect(card.locator('.notice')).toContainText('A VPN is set up');
  await noScroll(page);
  if (process.env.SHOTS) await card.screenshot({ path: `${process.env.SHOTS}/off-${page.viewportSize()!.width}.png` });
});

test('a rule keeps every field, a second one with its name is refused, one without effect says so', async ({
  page
}) => {
  await signIn(page, '#firewall-offload');
  await addRule(page, 'e2e-block', 'REJECT');
  await noScroll(page);
  if (process.env.SHOTS)
    await page.screenshot({ path: `${process.env.SHOTS}/edit-${page.viewportSize()!.width}.png`, fullPage: true });
  await save(page);
  const keep = page.getByRole('dialog').getByRole('button', { name: /^Keep changes/ });
  await keep.click({ timeout: 20_000 });
  await expect(keep).toHaveCount(0);

  await addRule(page, 'e2e-block', 'ACCEPT');
  await save(page);
  await expect(page.locator('.toast').filter({ hasText: 'already a rule called "e2e-block"' })).toBeVisible();
  await field(page, 'Rule name').fill('e2e-allow');
  await save(page);
  await keep.click({ timeout: 20_000 });
  const row = page.locator(wide(page) ? 'tr' : '.mcard').filter({ has: page.locator('b', { hasText: /^e2e-allow$/ }) });
  await expect(row).toContainText('No effect: "e2e-block" above already decides this traffic.');
  await expect(page.getByText(/No effect: "/).locator('visible=true')).toHaveCount(1);
  await noScroll(page);
  if (process.env.SHOTS) await row.screenshot({ path: `${process.env.SHOTS}/row-${page.viewportSize()!.width}.png` });
  await row.getByRole('button', { name: 'Edit' }).click();
  await expect(field(page, 'Source MAC')).toHaveValue('02:00:00:00:00:77');
  await expect(field(page, 'Source IP or CIDR')).toHaveValue('192.168.1.77');
});
