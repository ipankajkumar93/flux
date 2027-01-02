// Guest and IoT pages: the switch "Broadcast on access points" and what each access point says; IoT explains
// searching (HW-103); on an Adopted AP both pages are closed and say where these networks are set up (HW-142).
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

const NETS = [
  ['guest-wi-fi', 'Guest Wi-Fi'],
  ['iot-wi-fi', 'IoT Wi-Fi']
] as const;
const main = (page: Page) => page.locator('.main');
const card = (page: Page) => main(page).locator('section.panel', { hasText: 'Broadcast on access points' });
const toggle = (page: Page) => card(page).getByRole('checkbox', { name: 'Broadcast on access points' });
const keep = (page: Page) => page.getByRole('button', { name: /^Keep changes/ }).click({ timeout: 60_000 });

async function open(page: Page, route: string) {
  await signIn(page, `#${route}`);
  const create = main(page).getByRole('button', { name: /^Create (guest network|IoT Wi-Fi)$/ });
  await expect(create.or(toggle(page)).first()).toBeAttached({ timeout: 20_000 });
  if (await create.isVisible()) {
    await create.click();
    await keep(page);
  }
  await expect(toggle(page)).toBeAttached();
}
const set = async (page: Page, on: boolean) => {
  if ((await toggle(page).isChecked()) === on) return;
  await card(page).locator('label.toggle').click();
  await keep(page);
  await expect(toggle(page)).toBeChecked({ checked: on });
};

/** The page asks for the sign-in to the access points; in the demo only office-beacon has HTTPS. */
async function signInToAps(page: Page) {
  const note = main(page).locator('.ap-note');
  await expect(note).toContainText('there too.');
  await note.getByRole('button', { name: /^Sign in/ }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('checkbox', { name: /office-beacon/ }).check();
  await dlg.getByRole('button', { name: 'Another password' }).click();
  await dlg.getByLabel('Password', { exact: true }).fill('right');
  await dlg.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dlg).toBeHidden();
  await expect(note, 'the others still have to be signed in to').not.toContainText('office-beacon');
  // The note lines up with the card it belongs to.
  const [box, frame] = [await note.boundingBox(), await card(page).boundingBox()];
  expect(Math.abs(box!.x - frame!.x)).toBeLessThan(1);
  expect(Math.abs(box!.width - frame!.width)).toBeLessThan(1);
}

for (const [route, name] of NETS) {
  test(`${name}: on the access points with one switch, off again names them`, async ({ page }, info) => {
    await open(page, route);
    await set(page, false);
    await expect(card(page)).toContainText('Now only this router broadcasts it, not');
    await expect(card(page)).toContainText('office-beacon');
    await set(page, true);
    await expect(card(page).locator('.share-list tbody tr'), 'nothing is claimed about access points it cannot ask').toHaveCount(0);
    await signInToAps(page);
    await expect(card(page).locator('.share-list tbody tr')).toHaveCount(1);
    await expect(card(page).locator('.share-list tbody tr', { hasText: 'office-beacon' })).toContainText('On the air', { timeout: 30_000 });
    if (route === 'iot-wi-fi') await expect(main(page)).toContainText('Casting, AirPlay and printer search');
    expect(await cardOverflow(page)).toEqual([]);
    if (process.env.SHOT_DIR)
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        await page.waitForTimeout(800); // the colours fade over
        await card(page).locator('xpath=..').screenshot({ path: `${process.env.SHOT_DIR}/${route}-${info.project.name}-${theme}.png` });
      }
  });

  test(`${name}: an Adopted AP has none of its own and says where it is set up`, async ({ page }) => {
    await page.goto('/?meshrole=adopt#' + route);
    await page.getByRole('button', { name: /^Sign in/ }).click();
    await expect(main(page)).toContainText(`${name} is set up on the Gateway.`);
    await expect(main(page).getByRole('button', { name: /^Create/ })).toHaveCount(0);
  });
}

test('an access point that loses the way later: the open page notices it, and that it is back', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, 'guest-wi-fi');
  await set(page, false);
  await set(page, true);
  await signInToAps(page);
  await expect(card(page)).toContainText('On the air', { timeout: 30_000 });
  const lane = (search: string) =>
    page.evaluate((s) => history.replaceState(null, '', location.pathname + s + location.hash), search);
  await lane('?lane=blocked');
  await expect(card(page)).toContainText('does not get through to it', { timeout: 40_000 });
  await lane('');
  await expect(card(page)).not.toContainText('does not get through to it', { timeout: 40_000 });
  await expect(card(page)).toContainText('On the air');
});

for (const [lane, says] of [
  ['blocked', 'does not get through to it'],
  ['mixed', 'stays off to keep your devices separate'],
  ['filter', 'could not load its protection rules']
] as const)
  test(`an access point that keeps the network off says why: ${lane}`, async ({ page }) => {
    await page.goto(`/?lane=${lane}#guest-wi-fi`);
    await page.getByRole('button', { name: /^Sign in/ }).click();
    const create = main(page).getByRole('button', { name: 'Create guest network' });
    await expect(create.or(toggle(page)).first()).toBeAttached({ timeout: 20_000 });
    if (await create.isVisible()) {
      await create.click();
      await keep(page);
    }
    // Right above the IPv6 card (user, 2026-12-30).
    await expect
      .poll(async () => {
        const titles = await main(page).locator('section.panel h2').allInnerTexts();
        return titles[titles.findIndex((t) => t.startsWith('Broadcast on access points')) + 1] ?? '';
      })
      .toMatch(/^IPv6/);
    await expect(toggle(page)).toBeAttached();
    await set(page, false);
    await set(page, true);
    await signInToAps(page);
    await expect(card(page)).toContainText(says, { timeout: 30_000 });
    expect(await cardOverflow(page)).toEqual([]);
  });
