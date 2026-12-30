// WIFI-23 (user request 2026-12-29): country and transmit power per band while creating and editing a Unified Wi-Fi.
// The test network is new; power and country are the router's own and are put back.
import { test, expect, type Locator, type Page } from '@playwright/test';
import { DUT, expectColumn, rowId } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { proof } from './lib/proof';
import { sh, uciChanges, uciGet, waitFor } from './lib/router';
import { clickIfShown, keepChanges, openBand, openRoute, signIn } from './lib/ui';

test.beforeAll(() => expectColumn());
const NAME = 'FluxHIL-UNI';
const main = (page: Page) => page.locator('.main');
let before: Both;
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
});
test.afterEach(() => putBoth(before));

const power = (at: Locator, band: string) => at.getByRole('combobox', { name: `Transmit power on ${band}` });
const dbm = (radio: 'radio0' | 'radio1') => uciGet(DUT, `wireless.${radio}.txpower`);
/** What the access point of this network really transmits with on phy N. */
const onAir = (phy: number) =>
  Number(
    sh(
      DUT,
      `i=$(iw dev | awk '/Interface/{i=$2} /ssid ${NAME}$/{if (i ~ /^phy${phy}-/) print i}' | head -1); [ -n "$i" ] && iw dev $i info | sed -n 's/.*txpower \\([0-9]*\\).*/\\1/p'; true`
    ) || NaN
  );
async function apply(page: Page, button: Locator) {
  await button.click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
}
async function edit(page: Page) {
  await openRoute(page, 'main-wi-fi');
  await main(page).locator('.shared-row').filter({ hasText: NAME }).getByRole('button', { name: 'Edit' }).click();
  return page.getByRole('dialog', { name: new RegExp(NAME) });
}

test(`@mutate @wuni ${rowId('WIFI-23')} Unified Wi-Fi: transmit power per band and one country, created, edited, and equal on the band tabs`, async ({
  page
}) => {
  test.setTimeout(900_000);
  const country = uciGet(DUT, 'wireless.radio0.country');
  await signIn(page, DUT);
  await openRoute(page, 'main-wi-fi');
  const form = main(page).locator('.panel', { hasText: 'Add Unified Wi-Fi' });
  await form.getByPlaceholder('e.g. Home-WiFi').fill(NAME);
  await form.locator('.pw-wrap input').fill('qv7Rk2mW#z9pLx4');
  const lists = form.getByRole('combobox', { name: /^Transmit power on / });
  await expect(lists).toHaveCount(2);
  const entries = (await lists.locator('option').allInnerTexts()).map((t) => t.trim());
  expect(entries.filter((t) => !/^(Auto|\d+ dBm)$/.test(t))).toEqual([]);
  const tops = await lists.evaluateAll((l) => l.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size, 'one line').toBe(1);
  proof('WIFI-23', 'the power of every band in one line, entries in dBm only');
  await power(form, '2.4 GHz').selectOption('10');
  await power(form, '5 GHz').selectOption('14');
  await expect(form.getByLabel('Country / region')).toHaveValue(country);
  await apply(page, form.getByRole('button', { name: 'Create on all bands' }));
  await keepChanges(page, 180_000);
  expect([dbm('radio0'), dbm('radio1')]).toEqual(['10', '14']);
  expect(
    await waitFor(() => onAir(0) === 10 && onAir(1) === 14, 90_000, 3000),
    `on air: ${onAir(0)}, ${onAir(1)}`
  ).toBe(true);
  proof('WIFI-23', 'created with a power per band: saved and really transmitted on each band');

  let dlg = await edit(page);
  await expect(power(dlg, '2.4 GHz')).toHaveValue('10');
  await power(dlg, '2.4 GHz').selectOption('17');
  await apply(page, dlg.getByRole('button', { name: 'Save on all bands' }));
  await keepChanges(page, 180_000);
  expect([dbm('radio0'), dbm('radio1')]).toEqual(['17', '14']);
  expect(
    await waitFor(() => onAir(0) === 17 && onAir(1) === 14, 90_000, 3000),
    `on air: ${onAir(0)}, ${onAir(1)}`
  ).toBe(true);
  proof('WIFI-23', 'edited: the new power replaces the old one, the other band keeps its own');

  await openBand(page, '2.4 GHz');
  const adv = main(page).locator('details.adv', { hasText: 'Transmit power' }).first();
  if (!(await adv.evaluate((d) => (d as HTMLDetailsElement).open))) await adv.locator('summary').click();
  const own = adv.locator('.form-row', { hasText: 'Transmit power' }).locator('select');
  await expect(own).toHaveValue('17');
  await own.selectOption('12');
  await apply(page, main(page).getByRole('button', { name: 'Apply', exact: true }));
  await keepChanges(page, 180_000);
  dlg = await edit(page);
  await expect(power(dlg, '2.4 GHz')).toHaveValue('12');
  await expect(power(dlg, '5 GHz')).toHaveValue('14');
  proof('WIFI-23', 'the band tab and the unified form show the same value, whichever changed it');

  // Another country, not kept: everything goes back by itself.
  const other = country === 'US' ? 'GB' : 'US';
  await dlg.getByLabel('Country / region').selectOption(other);
  await power(dlg, '5 GHz').selectOption('');
  await apply(page, dlg.getByRole('button', { name: 'Save on all bands' }));
  expect(await waitFor(() => uciGet(DUT, 'wireless.radio1.country') === other, 40_000)).toBe(true);
  expect(uciGet(DUT, 'wireless.radio0.country'), 'both bands').toBe(other);
  await page
    .getByRole('button', { name: /^Revert/ })
    .first()
    .click({ timeout: 60_000 });
  expect(
    await waitFor(() => uciGet(DUT, 'wireless.radio0.country') === country && dbm('radio1') === '14', 60_000)
  ).toBe(true);
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000), 'nothing staged').toBe(true);
  proof('WIFI-23', 'not kept: power and country are as before');

  dlg = await edit(page);
  await dlg.getByLabel('Country / region').selectOption(other);
  await power(dlg, '5 GHz').selectOption('');
  await apply(page, dlg.getByRole('button', { name: 'Save on all bands' }));
  await keepChanges(page, 180_000);
  expect([uciGet(DUT, 'wireless.radio0.country'), uciGet(DUT, 'wireless.radio1.country')]).toEqual([other, other]);
  expect(await waitFor(() => onAir(0) > 0 && onAir(1) > 0, 90_000, 3000), 'on the air on both bands').toBe(true);
  proof('WIFI-23', 'one country on every band, and the networks stay on the air');
  expect(sh(DUT, 'uci -q get wireless.radio1.txpower || echo gone'), 'Auto').toBe('gone');
  proof('WIFI-23', 'Auto removes the setting');
});
