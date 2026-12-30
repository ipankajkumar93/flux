// Unified Wi-Fi: country (one for all bands) and transmit power (per band) while creating and editing. They are the
// settings of the band tabs: whichever place changes them, the other one shows the new value.
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

const main = (page: Page) => page.locator('.main');
const power = (at: ReturnType<Page['locator']>, band: string) =>
  at.getByRole('combobox', { name: `Transmit power on ${band}` });
const openTab = (page: Page, name: string) =>
  main(page)
    .getByRole('tab', { name, exact: true })
    .or(main(page).getByRole('button', { name, exact: true }))
    .first()
    .click();
async function keep(page: Page) {
  const risk = page.getByRole('button', { name: 'Apply with rollback timer' });
  const ok = page.getByRole('button', { name: /^Keep changes/ });
  await expect(risk.or(ok).first()).toBeVisible({ timeout: 30_000 });
  if (await risk.isVisible()) await risk.click();
  await ok.click({ timeout: 60_000 });
  await expect(ok).toBeHidden({ timeout: 30_000 });
}
async function openEdit(page: Page, ssid: string) {
  await main(page).locator('.shared-row').filter({ hasText: ssid }).getByRole('button', { name: 'Edit' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toBeVisible();
  return dlg;
}
/** Transmit power on the band's own tab. */
async function bandPower(page: Page, band: string) {
  await openTab(page, band);
  const adv = main(page).locator('details.adv', { hasText: 'Transmit power' }).first();
  if (!(await adv.evaluate((d) => (d as HTMLDetailsElement).open))) await adv.locator('summary').click();
  return adv.locator('.form-row', { hasText: 'Transmit power' }).locator('select');
}
/** Every band's power in one line, each value readable, and entries in dBm only. */
async function oneLine(at: ReturnType<Page['locator']>) {
  const all = at.getByRole('combobox', { name: /^Transmit power on / });
  await expect(all).toHaveCount(3);
  const seen = await all.evaluateAll((els) =>
    els.map((e) => {
      const s = e as HTMLSelectElement;
      const c = getComputedStyle(s);
      const g = document.createElement('canvas').getContext('2d')!;
      g.font = c.font;
      const text = Math.max(...[...s.options].map((o) => g.measureText(o.text).width));
      return {
        top: Math.round(s.getBoundingClientRect().top),
        fits: text <= s.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight),
        text: Math.ceil(text),
        room: Math.floor(s.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight)),
        entries: [...s.options].map((o) => o.text.trim())
      };
    })
  );
  expect(new Set(seen.map((s) => s.top)).size, 'one line').toBe(1);
  for (const s of seen) {
    expect(s.fits, `the longest entry (${s.text} px) fits in ${s.room} px`).toBe(true);
    expect(s.entries.filter((t) => !/^(Auto|\d+ dBm)$/.test(t))).toEqual([]);
  }
}
async function shots(page: Page, name: string, project: string) {
  if (!process.env.SHOT_DIR) return;
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await page.waitForTimeout(800); // the colours fade over
    await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${project}-${theme}.png` });
  }
}

test('create with a power per band and one country; edit and the band tabs always agree', async ({ page }, info) => {
  test.setTimeout(120_000);
  await signIn(page, '#main-wi-fi');
  const form = main(page).locator('.panel', { hasText: 'Add Unified Wi-Fi' });
  await form.getByPlaceholder('e.g. Home-WiFi').fill('Everywhere');
  await form.locator('.pw-wrap input').fill('qv7Rk2mW#z9pLx4');
  await power(form, '2.4 GHz').selectOption('10');
  await power(form, '5 GHz').selectOption('17');
  await form.getByLabel('Country / region').selectOption('DE');
  await expect(form).toContainText('may not be allowed in DE');
  expect(await cardOverflow(page)).toEqual([]);
  await oneLine(form);
  await form.getByLabel('Country / region').scrollIntoViewIfNeeded();
  await shots(page, 'create', info.project.name);
  await form.getByRole('button', { name: 'Create on all bands' }).click();
  await keep(page);

  let dlg = await openEdit(page, 'Everywhere');
  await expect(power(dlg, '2.4 GHz')).toHaveValue('10');
  await expect(power(dlg, '5 GHz')).toHaveValue('17');
  await expect(dlg.getByLabel('Country / region')).toHaveValue('DE');
  await oneLine(dlg);
  await power(dlg, '5 GHz').scrollIntoViewIfNeeded();
  await shots(page, 'edit', info.project.name);
  // Only the power changes, and only on 5 GHz.
  await power(dlg, '5 GHz').selectOption('23');
  await dlg.getByRole('button', { name: 'Save on all bands' }).click();
  await keep(page);
  await expect(await bandPower(page, '5 GHz')).toHaveValue('23');
  await expect(await bandPower(page, '2.4 GHz')).toHaveValue('10');

  // The other way round: changed on the band's tab, seen in Unified Wi-Fi.
  await (await bandPower(page, '2.4 GHz')).selectOption('14');
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await keep(page);
  await openTab(page, 'Unified Wi-Fi');
  await expect(power(form, '2.4 GHz')).toHaveValue('14');
  await expect(power(form, '5 GHz')).toHaveValue('23');
  dlg = await openEdit(page, 'Everywhere');
  await expect(power(dlg, '2.4 GHz')).toHaveValue('14');
  // Cancel throws the choice away.
  await power(dlg, '2.4 GHz').selectOption('5');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  dlg = await openEdit(page, 'Everywhere');
  await expect(power(dlg, '2.4 GHz')).toHaveValue('14');
});

test('Beacons: the same dBm-only list in Radio Tuning', async ({ page }, info) => {
  await signIn(page, '#beacons');
  await main(page).getByRole('button', { name: 'Manage' }).first().click();
  const tabs = page.locator('.ap-tabs button');
  const form = page.locator('form.asi');
  await expect(tabs.first().or(form)).toBeVisible();
  if (!(await tabs.first().isVisible())) await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  await tabs.filter({ hasText: /Radio Tuning|Wi-Fi/ }).click();
  const adv = main(page).locator('details.adv', { hasText: 'Transmit power' }).first();
  await adv.locator('summary').click();
  const list = adv.getByRole('combobox', { name: /^Transmit power/ });
  await expect(list).toBeVisible();
  const entries = (await list.locator('option').allInnerTexts()).map((t) => t.trim());
  expect(entries.length).toBeGreaterThan(5);
  expect(entries.filter((t) => !/^(Auto|\d+ dBm)$/.test(t))).toEqual([]);
  expect(await cardOverflow(page)).toEqual([]);
  await list.scrollIntoViewIfNeeded();
  await shots(page, 'beacon', info.project.name);
});
