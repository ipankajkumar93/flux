// Guest and IoT pages: the IPv6 card (TO_DO F-8). The demo shares a provider range out like a real router; ?v6= is its
// size (56, 60, 62, 64 or none).
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, squeezed, watchErrors } from './helpers';

const main = (page: Page) => page.locator('.main');
const card = (page: Page) => main(page).locator('section.panel', { has: page.getByRole('heading', { name: /^IPv6/ }) });
const toggle = (page: Page) => card(page).getByRole('checkbox', { name: 'IPv6' });
const keep = async (page: Page) => {
  const b = page.getByRole('button', { name: /^Keep changes/ });
  await b.click({ timeout: 60_000 });
  await expect(b).toBeHidden();
};

async function open(page: Page, route: string, v6: string) {
  await page.goto(`/?v6=${v6}#${route}`);
  await page.getByRole('button', { name: /^Sign in/ }).click();
  const create = main(page).getByRole('button', { name: /^Create (guest network|IoT Wi-Fi)$/ });
  await expect(create.or(card(page)).first()).toBeVisible({ timeout: 20_000 });
  if (await create.isVisible()) {
    await create.click();
    await keep(page);
  }
  await expect(card(page)).toBeVisible();
}
const setGuest = async (page: Page, on: boolean) => {
  if ((await toggle(page).isChecked()) === on) return;
  await card(page).locator('label.toggle').click();
  await keep(page);
  await expect(toggle(page)).toBeChecked({ checked: on });
};
async function shots(page: Page, name: string, project: string) {
  expect(await cardOverflow(page)).toEqual([]);
  expect(await squeezed(page)).toEqual([]);
  if (!process.env.SHOT_DIR) return;
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await page.waitForTimeout(800); // the colours fade over
    await card(page).screenshot({ path: `${process.env.SHOT_DIR}/v6-${name}-${project}-${theme}.png` });
  }
}

test('Guest: on with a range of its own, off again, on again', async ({ page }, info) => {
  const errors = watchErrors(page);
  await open(page, 'guest-wi-fi', '56');
  await setGuest(page, false);
  await expect(card(page)).toContainText('Guests use IPv4');
  await setGuest(page, true);
  await expect(card(page)).toContainText('IPv6 addresses of your provider (2001:db8:0:', { timeout: 15_000 });
  await shots(page, 'guest-on', info.project.name);
  expect(errors).toEqual([]);
});

test('Guest: one range only: it cannot be turned on, and the card says why', async ({ page }, info) => {
  await open(page, 'guest-wi-fi', '64');
  await setGuest(page, false).catch(() => {});
  await expect(card(page)).toContainText('gives one IPv6 range only, and the main network uses it');
  await expect(toggle(page)).toBeDisabled();
  await shots(page, 'guest-single', info.project.name);
});

test('Guest: the main network takes everything: Flux asks before it makes room', async ({ page }) => {
  await open(page, 'guest-wi-fi', '60');
  await expect(card(page)).toContainText('takes the whole IPv6 range of your provider');
  await card(page).locator('label.toggle').click();
  const dlg = page.getByRole('dialog');
  await expect(dlg).toContainText('Your own devices keep their IPv6 addresses.');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(toggle(page)).not.toBeChecked();
  await card(page).locator('label.toggle').click();
  await dlg.getByRole('button', { name: 'Make room' }).click();
  await keep(page);
  await expect(card(page)).toContainText('IPv6 addresses of your provider (2001:db8:0:', { timeout: 15_000 });
});

test('Guest: no IPv6 from the provider: no error, and it says so', async ({ page }) => {
  await open(page, 'guest-wi-fi', 'none');
  await expect(card(page)).toContainText('gives no IPv6 range right now');
  await setGuest(page, true);
  await expect(card(page)).toContainText('It starts by itself when there is one.');
});

test('IoT: off, private only, with internet', async ({ page }, info) => {
  await open(page, 'iot-wi-fi', '56');
  const pick = async (name: string) => {
    const b = card(page).getByRole('button', { name, exact: true });
    if ((await b.getAttribute('aria-pressed')) === 'true') return;
    await b.click();
    await keep(page);
    await expect(b).toHaveAttribute('aria-pressed', 'true');
  };
  await pick('Off');
  await expect(card(page)).toContainText('IoT devices use IPv4.');
  await pick('Private only');
  await expect(card(page)).toContainText('private addresses (fd12:3456:789a:', { timeout: 15_000 });
  const seg = card(page).locator('.seg');
  expect(await seg.evaluate((e) => e.scrollWidth - e.clientWidth), 'every choice is in view').toBeLessThanOrEqual(0);
  await shots(page, 'iot-private', info.project.name);
  await pick('With internet');
  await expect(card(page)).toContainText('IPv6 addresses of your provider (2001:db8:0:', { timeout: 15_000 });
});

test('IoT: one range only: private still works, internet cannot be chosen', async ({ page }) => {
  await open(page, 'iot-wi-fi', '64');
  await expect(card(page).getByRole('button', { name: 'With internet' })).toBeDisabled();
  await expect(card(page).getByRole('button', { name: 'Private only' })).toBeEnabled();
});
