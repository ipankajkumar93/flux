// Snapshots card (rows that open, passphrase asked in the download dialog) and Active DHCP Leases.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('a snapshot is only downloaded with a passphrase or an explicit choice', async ({ page }) => {
  await signIn(page, '#firmware-backup');
  await page.getByRole('button', { name: 'Take snapshot + download' }).click();
  const dlg = page.getByRole('dialog', { name: 'Download snapshot' });
  const save = dlg.getByRole('button', { name: 'Download encrypted' });
  await expect(save).toBeDisabled();
  await dlg.getByLabel('Passphrase', { exact: true }).fill('correct horse');
  await dlg.getByLabel('Repeat passphrase').fill('other');
  await expect(dlg.getByRole('alert')).toHaveText('The two passphrases do not match.');
  await expect(save).toBeDisabled();
  await dlg.getByLabel('Repeat passphrase').fill('correct horse');
  let file = page.waitForEvent('download');
  await save.click();
  expect((await file).suggestedFilename()).toMatch(/\.enc\.json$/);
  await expect(dlg).toBeHidden();

  await page.locator('.snp-list').getByRole('button', { name: 'Download' }).first().click();
  await expect(dlg.getByLabel('Passphrase', { exact: true }), 'the passphrase is not kept').toHaveValue('');
  await dlg.getByRole('checkbox', { name: /Download without a passphrase/ }).check();
  file = page.waitForEvent('download');
  await dlg.getByRole('button', { name: 'Download anyway' }).click();
  expect((await file).suggestedFilename()).toMatch(/^flux-snapshot-[\d-]+\.json$/);
});

test('copies outside the router open in place and fit a 320 px phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await signIn(page, '#firmware-backup');
  const card = page.locator('.snp');
  await expect(card.getByRole('button', { name: 'Restore from file…' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Refresh' })).toBeHidden();
  for (const s of await card.locator('summary').all()) await s.click();
  await expect(card.getByRole('button', { name: 'Refresh' })).toBeVisible();
  const list = card.locator('.scw-list');
  expect(await list.evaluate((l) => l.scrollWidth - l.clientWidth)).toBeLessThanOrEqual(0);
});

test('Active Leases: Action ends where its buttons end, Static devices opens that filter', async ({
  page,
  isMobile
}) => {
  await signIn(page, '#local-network');
  await page.getByRole('tab', { name: /^Active Leases/ }).click();
  if (!isMobile) {
    const right = (sel: string) =>
      page.locator(sel).evaluate((e) => {
        const r = document.createRange();
        r.selectNodeContents(e);
        return Math.round(r.getBoundingClientRect().right);
      });
    expect(await right('table.clients th:last-child')).toBe(
      await right('table.clients tbody tr:first-child td:last-child')
    );
  }
  await page.getByRole('button', { name: 'Static devices' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Devices' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Static IP', exact: true })).toHaveAttribute('aria-selected', 'true');
});
