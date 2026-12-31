// One sign-in window for access points on every page (user decision 2026-12-27). In the demo every password works
// except "wrong".
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn, squeezed, watchErrors } from './helpers';

const dialog = (page: Page) => page.getByRole('dialog');
const main = (page: Page) => page.locator('.main');
/** The one notice that asks for a sign-in (ApSignInNote), the same on every page. */
const note = (page: Page) => page.locator('.ap-note');

async function signInOnly(page: Page, name: string): Promise<void> {
  await note(page).first().getByRole('button').click();
  await dialog(page)
    .getByRole('checkbox', { name: new RegExp(name) })
    .check();
  await dialog(page).getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dialog(page)).toBeHidden();
}

test('Devices: all at once, a router with its own password is asked for it in its row', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, '#devices');
  await main(page)
    .getByRole('button', { name: /^Sign in to all \(\d\)$/ })
    .click();
  const dlg = dialog(page);
  await expect(dlg.getByRole('heading')).toHaveText('Sign in to access points');
  await expect(dlg.getByRole('button', { name: 'Gateway password' })).toHaveAttribute('aria-pressed', 'true');
  // Never signed in from this browser: nothing is ticked, so nothing can be sent.
  await expect(dlg.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(dlg.getByRole('button', { name: 'Sign in', exact: true })).toBeDisabled();

  await dlg.getByRole('checkbox', { name: /office-beacon/ }).check();
  await dlg.getByRole('button', { name: 'Another password' }).click();
  await dlg.getByLabel('Password', { exact: true }).fill('wrong');
  await dlg.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dlg.getByText('Wrong password')).toBeVisible();
  await dlg.getByLabel('Password of office-beacon').fill('right');
  await dlg.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dlg).toBeHidden();
  await expect(page.locator('.toast')).toContainText('Signed in to office-beacon.');
  await expect(page).toHaveURL(/devices/);

  const reopen = async () => {
    await page.reload();
    await page
      .getByRole('button', { name: /^Sign in/ })
      .first()
      .click();
    await main(page)
      .getByRole('button', { name: /^Sign in to all/ })
      .click();
  };
  // A page reload keeps it signed in, so only the others are listed.
  await reopen();
  await expect(dialog(page).getByRole('checkbox').first()).toBeVisible();
  await expect(dialog(page).getByRole('checkbox', { name: /office-beacon/ })).toHaveCount(0);
  // A new session in the same browser: known, so ticked in advance; the others are not.
  await page.evaluate(() => sessionStorage.clear());
  await reopen();
  await expect(dialog(page).getByRole('checkbox', { name: /office-beacon/ })).toBeChecked();
  await expect(dialog(page).getByRole('checkbox', { checked: true })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('Mesh Wi-Fi: signing in on top of the page, and the row appears and can be used', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, '#mesh-wi-fi');
  const row = page.locator('.bh-row').filter({ hasText: 'office-beacon' });
  await expect(note(page)).toContainText('office-beacon');
  await expect(page.locator('.bh-row'), 'only the Monitored AP: the note names the others').toHaveCount(1);
  await signInOnly(page, 'office-beacon');
  await expect(page).toHaveURL(/mesh/);
  await expect(row.getByRole('button', { name: 'Set up' })).toBeVisible();
  await expect(note(page)).not.toContainText('office-beacon');
  await page
    .locator('.bh-row')
    .getByRole('button', { name: /^Manage / })
    .click();
  await expect(page).toHaveURL(/#beacons/);
  expect(errors).toEqual([]);
});

test('the same window from Channel Scanner, Parental Controls, Config Health and Beacons', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page);
  for (const id of ['channel-scanner', 'parental-controls', 'config-health', 'beacons', 'devices']) {
    await page.evaluate((h) => (location.hash = h), id);
    await main(page)
      .getByRole('button', { name: /^Sign in to all/ })
      .click();
    await expect(dialog(page).getByRole('heading'), id).toHaveText('Sign in to access points');
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(page)).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

test('a list beside the note never repeats the access points the note names', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page);
  for (const [id, rows] of [
    ['wi-fi-schedule', '.wsa-row'],
    ['channel-scanner', '.ac-router'],
    ['mesh-wi-fi', '.bh-row'],
    ['firmware-backup', '.peer-rows li'],
    ['config-health', '[id^="health-router-"]']
  ] as const) {
    await page.evaluate((h) => (location.hash = h), id);
    if (id === 'firmware-backup') {
      await main(page).locator('summary').filter({ hasText: 'Copies on other routers' }).click();
      await main(page).getByRole('button', { name: 'Exchange with access points now' }).click();
    }
    await expect(note(page), id).toHaveCount(1);
    const names = (await note(page).locator('b').first().innerText()).split(', ');
    expect(names.length, id).toBeGreaterThan(1);
    const texts = await main(page).locator(rows).allInnerTexts();
    for (const name of names)
      for (const row of texts.filter((x) => x.includes(name))) expect(row, `${id}: ${name}`).toContain('Out of sync');
    await expect(main(page).getByText('Not signed in', { exact: true }), id).toHaveCount(0);
    expect([...(await cardOverflow(page)), ...(await squeezed(page))], id).toEqual([]);
  }
  expect(errors).toEqual([]);
});

test('Channel Scanner: the first Wi-Fi scan runs after the card has loaded', async ({ page }) => {
  await signIn(page, '#channel-scanner');
  await page.locator('.ac-router').first().waitFor();
  await expect(page.getByRole('button', { name: 'Rescan' })).toBeEnabled({ timeout: 20_000 });
  await expect(main(page).getByRole('button', { name: /^Sign in to all/ })).toBeVisible();
});

test('Beacons > Manage opens the same window, then shows the same notice; a refused Gateway password asks for the router’s own', async ({
  page
}) => {
  await signIn(page, '#beacons');
  await main(page).getByRole('button', { name: 'Manage', exact: true }).locator('visible=true').first().click();
  const form = page.locator('form.asi');
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(note(page)).toContainText('Its status and settings are not shown until you sign in.');
  await note(page)
    .getByRole('button', { name: /^Sign in to / })
    .click();
  await form.getByRole('button', { name: 'Another password' }).click();
  await form.getByLabel('Password', { exact: true }).fill('wrong');
  await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(form.getByRole('alert')).toBeVisible();
  await form.getByRole('button', { name: 'Gateway password' }).click();
  await form.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(page.locator('.ap-tabs')).toBeVisible();
});

test('a router without HTTPS: nothing is sent over plain HTTP until it is allowed', async ({ page }) => {
  await signIn(page, '#mesh-wi-fi');
  await note(page).getByRole('button').click();
  await dialog(page)
    .getByRole('checkbox', { name: /garage-ap/ })
    .check();
  await dialog(page).getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dialog(page)).toContainText('does not answer over HTTPS');
  await dialog(page).getByRole('button', { name: 'Allow HTTP and sign in' }).click();
  await expect(dialog(page)).toBeHidden();
});

for (const width of [320, 375, 1024]) {
  test(`the window fits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await signIn(page, '#devices');
    await main(page)
      .getByRole('button', { name: /^Sign in to all/ })
      .click();
    await dialog(page).getByRole('button', { name: 'Another password' }).click();
    expect(await dialog(page).evaluate((d) => d.scrollWidth - d.clientWidth)).toBeLessThanOrEqual(0);
    expect(await cardOverflow(page)).toEqual([]);
    expect(await squeezed(page)).toEqual([]);
  });
}

test('Beacons: an access point that did not prove itself is marked, not ticked, and paired by signing in', async ({
  page
}) => {
  const errors = watchErrors(page);
  await signIn(page, '?unpaired=192.168.1.2#beacons');
  const chip = main(page).getByText('Not paired', { exact: true }).filter({ visible: true });
  await expect(chip).toHaveCount(1);
  await main(page)
    .getByRole('button', { name: /^Sign in to all/ })
    .click();
  const dlg = dialog(page);
  await expect(dlg.getByText('Not paired', { exact: true })).toBeVisible();
  const box = dlg.getByRole('checkbox', { name: /192\.168\.1\.2/ });
  await expect(box).not.toBeChecked();
  await box.check();
  await dlg.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dlg).toBeHidden();
  await expect(chip).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Software: the note names a router that is not signed in; its row shows the update, without a button', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, '#software');
  const row = main(page).locator('tr, .mcard').filter({ hasText: '192.168.1.2' }).filter({ visible: true });
  const update = row.getByRole('button', { name: 'Update', exact: true });
  await expect(note(page)).toContainText('office-beacon');
  await expect(row.getByText('0.1.4-r1')).toBeVisible();
  await expect(row.getByText('Not signed in', { exact: true })).toHaveCount(0);
  await expect(update).toHaveCount(0);
  await signInOnly(page, 'office-beacon');
  await expect(page.locator('.toast')).toContainText('Signed in to office-beacon.');
  await expect(update).toBeVisible();
  await expect(dialog(page), 'it only signs in, no update is started').toHaveCount(0);
  expect(await squeezed(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('every page asks with the same card: names, reason, one button; none in rows or page headers', async ({
  page
}) => {
  test.setTimeout(120_000);
  const errors = watchErrors(page);
  await signIn(page);
  const looks = new Set<string>();
  for (const id of ['devices', 'parental-controls', 'config-health', 'beacons', 'software', 'mesh-wi-fi', 'channel-scanner']) {
    await page.evaluate((h) => (location.hash = h), id);
    await expect(note(page), id).toHaveCount(1);
    await expect(note(page), id).toContainText(/^Not signed in to .+ until you sign in\./);
    await expect(main(page).getByText('Not signed in', { exact: true }), `${id}: said once`).toHaveCount(0);
    if (process.env.SHOT_DIR)
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        await page.waitForTimeout(800); // the colours fade over
        await page.screenshot({ path: `${process.env.SHOT_DIR}/${id}-${test.info().project.name}-${theme}.png`, fullPage: true });
      }
    if (process.env.SHOT_DIR) await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    const button = note(page).getByRole('button', { name: /^Sign in to all \(\d\)$/ });
    await expect(button, id).toBeVisible();
    await expect(main(page).getByRole('button', { name: /^Sign in/ }), `${id}: no second button`).toHaveCount(1);
    await page.mouse.move(0, 0); // no hover colour
    await expect(button, id).toBeEnabled();
    await page.waitForTimeout(300);
    looks.add(
      await button.evaluate((b) => {
        const s = getComputedStyle(b);
        const c = getComputedStyle(b.closest('.notice')!);
        return [
          b.className,
          b.querySelectorAll('svg').length,
          s.backgroundColor,
          s.height,
          c.borderColor,
          c.backgroundColor,
          c.padding,
          c.fontSize
        ].join('|');
      })
    );
    expect([...(await cardOverflow(page)), ...(await squeezed(page))], id).toEqual([]);
  }
  expect([...looks], 'one look').toHaveLength(1);
  expect(errors).toEqual([]);
});

test('Remove: the notice signs in and the dialog comes back; the ports card uses the same notice', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page, '#overview');
  await page.getByRole('button', { name: 'Next router' }).click();
  await expect(note(page)).toContainText('Ports there are not shown until you sign in.');
  await page.evaluate(() => (location.hash = 'beacons'));
  const row = main(page).locator('tr, .mcard').filter({ hasText: '192.168.1.2' }).filter({ visible: true });
  await row.getByRole('button', { name: 'Remove' }).click();
  await dialog(page)
    .locator('.ap-note')
    .getByRole('button', { name: /^Sign in to / })
    .click();
  await expect(dialog(page), 'only the sign-in window').toHaveCount(1);
  await dialog(page).getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(dialog(page).getByRole('heading')).toContainText('Remove');
  await expect(dialog(page).locator('.ap-note')).toHaveCount(0);
  expect(errors).toEqual([]);
});
