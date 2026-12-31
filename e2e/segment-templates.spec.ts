// Network Segments: the Quick Templates stay after the first segment, and offer names and VLANs that are free.
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

const card = (page: Page, name: string) =>
  page.locator('.seg-preset-btn').filter({ has: page.getByText(name, { exact: true }) });

test('templates stay and offer a free name after a segment was made from one', async ({ page }) => {
  await signIn(page, '#network-segments');
  await expect(page.getByRole('heading', { name: 'Quick Templates' })).toBeVisible();
  await expect(page.locator('.seg-preset-btn')).toHaveCount(6);
  await card(page, 'Guest').click();
  const dialog = page.locator('.sw-dialog');
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.getByPlaceholder('Minimum 12 characters').first().fill('Demo-Password-123');
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.getByRole('button', { name: 'Create & apply' }).click();
  const keep = page.getByRole('button', { name: /^Keep/ }).first();
  await keep.click({ timeout: 30_000 });
  await expect(page.locator('.seg-cards')).toContainText('Guest', { timeout: 30_000 });

  await expect(page.locator('.seg-preset-btn')).toHaveCount(6);
  await expect(card(page, 'Guest 2')).toBeVisible();
  const top = async (sel: string) => (await page.locator(sel).first().boundingBox())!.y;
  expect(await top('.seg-presets'), 'the templates are above the segments').toBeLessThan(await top('.seg-cards'));
  await expect(card(page, 'Guest')).toHaveCount(0);
  await expect(card(page, 'IoT')).toBeVisible();
  await expect(page.getByText('Pick one to add another segment')).toBeVisible();
  const wide = await page.locator('.seg-presets').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(wide, 'nothing sticks out').toBeLessThanOrEqual(0);
  const over = await page.locator('.seg-card-h').evaluate((el) => {
    const b = el.querySelector('.seg-card-actions')!.getBoundingClientRect();
    return [...el.querySelectorAll('.seg-pill, h2')].filter((p) => {
      const r = p.getBoundingClientRect();
      return r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom;
    }).length;
  });
  expect(over, 'the buttons cover no label').toBe(0);

  await card(page, 'Guest 2').click();
  await expect(dialog.getByRole('textbox', { name: /Network Name/ })).toHaveValue('Guest 2');
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(dialog.getByText('already exists')).toHaveCount(0);
});

test('VLAN Mode: after Guest and IoT were used no two templates offer the same VLAN', async ({ page }, info) => {
  const keep = async () => page.getByRole('button', { name: /^Keep/ }).first().click({ timeout: 30_000 });
  await signIn(page, '#network-segments');
  await page.getByRole('button', { name: 'Enable VLAN Mode' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Rollback/ })
    .click();
  await keep();
  await expect(card(page, 'Guest')).toContainText('VLAN 10', { timeout: 30_000 });
  const dialog = page.locator('.sw-dialog');
  for (const name of ['Guest', 'IoT']) {
    await card(page, name).click();
    await dialog.getByRole('button', { name: 'Next', exact: true }).click();
    await dialog.getByPlaceholder('Minimum 12 characters').first().fill('Demo-Password-123');
    await dialog.getByRole('button', { name: 'Next', exact: true }).click();
    await dialog.getByRole('button', { name: 'Create & apply' }).click();
    await keep();
    await expect(card(page, `${name} 2`)).toBeVisible({ timeout: 30_000 });
  }
  await expect(card(page, 'Guest 2')).toContainText('VLAN 70');
  await expect(card(page, 'IoT 2')).toContainText('VLAN 80');
  const tags = (await page.locator('.seg-tag').allInnerTexts()).filter((t) => t.startsWith('VLAN'));
  expect(tags).toHaveLength(5);
  expect(new Set(tags).size, tags.join(', ')).toBe(5);
  if (process.env.SHOT_DIR) {
    await page
      .getByText('confirming router')
      .first()
      .waitFor({ state: 'hidden', timeout: 20_000 })
      .catch(() => {});
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForTimeout(400);
      await page.screenshot({ path: `${process.env.SHOT_DIR}/seg-${info.project.name}-${theme}.png`, fullPage: true });
    }
  }
});

test('what is typed in the wizard stays when the page reads the router again', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, '#network-segments');
  const dialog = page.locator('.sw-dialog');
  await card(page, 'Guest').click();
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.getByPlaceholder('Minimum 12 characters').first().fill('Demo-Password-123');
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.getByRole('button', { name: 'Create & apply' }).click();
  await page.getByRole('button', { name: /^Keep/ }).first().click({ timeout: 30_000 });

  // The next one is started at once: the page still reads the result of the change before.
  await card(page, 'IoT').click({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Next', exact: true }).click();
  await dialog.getByPlaceholder('Minimum 12 characters').first().fill('Other-Password-456');
  await page.waitForTimeout(12_000);
  await expect(dialog).toContainText('Step 2 of 3');
  await expect(dialog.getByPlaceholder('Minimum 12 characters').first()).toHaveValue('Other-Password-456');
});
