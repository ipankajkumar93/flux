// Devices: no block switch in the table; the drawer has the main buttons right under the device's name.
import { expect, test } from '@playwright/test';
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
