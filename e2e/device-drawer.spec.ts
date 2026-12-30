// Devices: no block switch in the table; the drawer has the main buttons right under the device's name.
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

test('block and unblock from the drawer; the buttons come before the details', async ({ page }, info) => {
  await signIn(page, '#devices');
  await expect(page.locator('.devtable').getByRole('checkbox')).toHaveCount(0);
  const cut = await page.locator('.dev-wrap').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(cut, 'every column fits, nothing to scroll sideways').toBeLessThanOrEqual(0);
  const cutNames = () =>
    page.locator('.dev-td-ap > span').evaluateAll((l) =>
      l
        .filter((e) => {
          const cell = e.parentElement!.getBoundingClientRect();
          return e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > cell.right + 1;
        })
        .map((e) => e.textContent)
    );
  expect(await cutNames(), 'access point names are shown in full').toEqual([]);
  const row = page.locator('.devtable tbody tr').filter({ hasText: 'Kitchen Echo Dot' });
  await row.locator('.hint').first().click();
  const drawer = page.getByRole('dialog', { name: 'Device details' });
  const y = async (name: string) => (await drawer.getByRole('button', { name }).boundingBox())!.y;
  const facts = (await drawer.locator('.facts').boundingBox())!.y;
  const header = (await drawer.locator('.devicon').boundingBox())!;
  for (const name of ['Pause Internet', 'Block Internet', 'Kick', 'Wake']) {
    expect(await y(name), name).toBeGreaterThan(header.y + header.height);
    expect(await y(name), name).toBeLessThan(facts);
  }
  const right = async (l: ReturnType<typeof drawer.locator>) => {
    const b = (await l.boundingBox())!;
    return b.x + b.width;
  };
  expect(
    await right(drawer.getByRole('button', { name: 'Block Internet' })),
    'not wider than the rest'
  ).toBeLessThanOrEqual((await right(drawer.locator('.facts'))) + 1);
  expect(await y('Open Parental Controls page'), 'stays at the bottom').toBeGreaterThan(facts);
  const parental = drawer.getByRole('button', { name: 'Open Parental Controls page' });
  expect((await parental.boundingBox())!.height, 'not squeezed').toBeGreaterThanOrEqual(36);
  expect(await cardOverflow(page)).toEqual([]);
  if (process.env.SHOT_DIR) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOT_DIR}/drawer-${info.project.name}.png` });
  }
  if (process.env.SHOT_DIR) {
    await parental.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOT_DIR}/bottom-${info.project.name}.png` });
  }
  await drawer.getByRole('button', { name: 'Block Internet' }).click();
  await expect(drawer.getByRole('button', { name: 'Unblock Internet' })).toBeEnabled({ timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(row.getByText('Blocked', { exact: true })).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/table-${info.project.name}.png` });
  await row.locator('.hint').first().click();
  await drawer.getByRole('button', { name: 'Unblock Internet' }).click();
  await expect(drawer.getByRole('button', { name: 'Block Internet' })).toBeEnabled({ timeout: 15_000 });
});

test('the table is never cut off, at any window width', async ({ page }, info) => {
  test.skip(info.project.name !== 'w1440', 'sets its own widths');
  await signIn(page, '#devices');
  await expect(page.locator('.devtable tbody tr').first()).toBeVisible();
  for (let width = 320; width <= 1600; width += 40) {
    await page.setViewportSize({ width, height: 900 });
    const cut = () => page.locator('.dev-wrap').evaluate((el) => el.scrollWidth - el.clientWidth);
    await expect.poll(cut, { message: `cut off at ${width} px` }).toBeLessThanOrEqual(0);
  }
});

test('friendly name: Save only for a change, typing during the save stays, no static IP button without one', async ({
  page
}, info) => {
  await signIn(page, '#devices');
  const rows = page.locator('.devtable tbody tr');
  await rows.filter({ hasText: 'Kitchen Echo Dot' }).locator('.hint').first().click();
  const drawer = page.getByRole('dialog', { name: 'Device details' });
  const name = drawer.locator('#dr-name');
  const save = name.locator('xpath=..').getByRole('button', { name: 'Save' });
  await expect(name).toBeVisible();
  await name.fill('hil-one');
  await expect(save).toBeEnabled();
  await save.click();
  await name.fill('hil-two');
  await expect(page.locator('.toast').filter({ hasText: 'Device renamed' })).toBeVisible({ timeout: 15_000 });
  await expect(save).toBeEnabled({ timeout: 15_000 });
  await expect(name, 'typed while the panel saved').toHaveValue('hil-two');
  await name.fill('hil-one');
  await expect(save, 'nothing to save').toBeDisabled();
  const ip = drawer.locator('#dr-ip');
  const del = drawer.getByRole('button', { name: /^Delete static IP/ });
  for (const b of await del.all()) await expect(b).not.toHaveText(/\(\)/);
  expect(await ip.count()).toBe(1);
  expect(await cardOverflow(page)).toEqual([]);
  if (process.env.SHOT_DIR) {
    await name.scrollIntoViewIfNeeded();
    for (const scheme of ['light', 'dark']) {
      await page.evaluate((s) => document.documentElement.setAttribute('data-theme', s), scheme);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${process.env.SHOT_DIR}/name-${scheme}-${info.project.name}.png` });
    }
  }
});

test('a private Wi-Fi address is explained; a name the router cannot keep is refused, a changed one is shown', async ({
  page
}, info) => {
  await signIn(page, '#devices');
  await page.locator('.devtable tbody tr').filter({ hasText: 'DE:AD:BE:00:60:01' }).locator('.hint').first().click();
  const drawer = page.getByRole('dialog', { name: 'Device details' });
  const note = drawer.getByRole('note').filter({ hasText: 'Private Wi-Fi address' });
  await expect(note).toContainText('static IP');
  if (process.env.SHOT_DIR) {
    await note.scrollIntoViewIfNeeded();
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForTimeout(800); // the colours fade over
      await page.screenshot({ path: `${process.env.SHOT_DIR}/private-${info.project.name}-${theme}.png` });
    }
  }
  const name = drawer.locator('#dr-name');
  const toast = (text: string | RegExp) => page.locator('.toast').filter({ hasText: text }).first();
  await name.fill('x'.repeat(64));
  await name.press('Enter');
  await expect(toast(/at most 63 characters/)).toBeVisible();
  await name.fill('😀');
  await name.press('Enter');
  await expect(toast(/letters A to Z/)).toBeVisible();
  await name.fill('Müllers Küche');
  await name.press('Enter');
  await expect(toast(/Saved as "Mullers-Kuche"/)).toBeVisible({ timeout: 30_000 });
  await expect(name, 'the field shows the saved name').toHaveValue('Mullers-Kuche', { timeout: 15_000 });
});

const DRAWER_CODE = /assets\/DeviceDrawer-[^/]+\.js$/;
const openEchoDot = (page: Page) =>
  page.locator('.devtable tbody tr').filter({ hasText: 'Kitchen Echo Dot' }).locator('.hint').first().click();

test('the drawer opens by itself when its code arrives after the click', async ({ page }) => {
  await page.route(DRAWER_CODE, async (route) => {
    await new Promise((r) => setTimeout(r, 4000));
    await route.continue();
  });
  await signIn(page, '#devices');
  await openEchoDot(page);
  await expect(page.getByRole('dialog', { name: 'Device details' })).toBeVisible({ timeout: 15_000 });
});

test('the drawer code cannot be loaded: said in words, the page still works', async ({ page }) => {
  await page.route(DRAWER_CODE, (route) => route.abort());
  await signIn(page, '#devices');
  await openEchoDot(page);
  await expect(page.getByText('Could not open the device. Reload the page.').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('dialog', { name: 'Device details' })).toHaveCount(0);
  await expect(page.locator('.devtable')).toBeVisible();
});
