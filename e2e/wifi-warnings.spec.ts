// Main Wi-Fi says what a change costs before it is applied (HW-92 to HW-95).
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

const main = (page: Page) => page.locator('.main');
const open = (page: Page, tab: string) =>
  main(page)
    .getByRole('tab', { name: tab, exact: true })
    .or(main(page).getByRole('button', { name: tab, exact: true }))
    .first()
    .click();
async function shot(page: Page, name: string, project: string) {
  if (!process.env.SHOT_DIR) return;
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await page.waitForTimeout(800); // the colours fade over
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${project}-${theme}.png` });
  }
}

test('+ Add SSID: the same name with another password is named with its band', async ({ page }, info) => {
  await signIn(page, '#main-wi-fi');
  await open(page, '2.4 GHz');
  const name = await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).inputValue();
  await open(page, '5 GHz');
  await main(page).getByRole('button', { name: '+ Add SSID' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Network name (SSID)').fill(name);
  await dlg.getByLabel('Password', { exact: true }).fill('An0ther-Passw0rd!x');
  await expect(dlg.getByRole('note')).toContainText(/another password on .*2\.4 GHz/);
  await expect(dlg.getByRole('button', { name: 'Create SSID' })).toBeEnabled();
  await shot(page, 'add', info.project.name);
  await dlg.getByLabel('Network name (SSID)').fill('Only-here');
  await expect(dlg.getByRole('note')).toHaveCount(0);
});

test('the running channel is shown, a new country warns about a fixed channel', async ({ page }, info) => {
  await signIn(page, '#main-wi-fi');
  await open(page, '5 GHz');
  const chan = main(page).getByRole('combobox', { name: 'Channel' });
  await expect(chan).toBeVisible();
  const other = await chan
    .locator('option')
    .evaluateAll((l) => l.map((o) => (o as HTMLOptionElement).value).filter((v) => v !== 'auto'));
  await chan.selectOption(other[1]!);
  await main(page).getByText('Advanced radio & access settings').click();
  const country = main(page).getByRole('combobox', { name: 'Country / region' });
  await country.selectOption((await country.inputValue()) === 'DE' ? 'JP' : 'DE');
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toContainText(`5 GHz is set to channel ${other[1]}`);
  await shot(page, 'country', info.project.name);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  expect(await cardOverflow(page)).toEqual([]);
});

test('Unified Wi-Fi says which band is off', async ({ page }, info) => {
  await signIn(page, '#main-wi-fi');
  await open(page, '2.4 GHz');
  await main(page)
    .getByRole('checkbox', { name: /^Enable 2\.4 GHz radio/ })
    .uncheck({ force: true });
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await page.getByRole('button', { name: 'Apply with rollback timer' }).click();
  await page.getByRole('button', { name: /^Keep changes/ }).click({ timeout: 60_000 });
  await open(page, 'Unified Wi-Fi');
  const note = main(page).getByRole('note').filter({ hasText: '2.4 GHz is off' });
  await expect(note).toBeVisible();
  await note.scrollIntoViewIfNeeded();
  await shot(page, 'off', info.project.name);
});
