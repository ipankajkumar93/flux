// Browser back/forward with unsaved edits: Flux keeps the page and asks first.
import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

test('Back with unsaved edits asks first; Cancel stays, Discard leaves', async ({ page }) => {
  await signIn(page, '#devices');
  await page.evaluate(() => (location.hash = 'firmware-backup'));
  await page.getByText('Files preserved across backups').click();
  await page.getByLabel('Extra files and folders to keep').fill('/etc/custom/e2e');

  await page.goBack();
  const dialog = page.getByRole('dialog', { name: 'Unsaved changes' });
  await expect(dialog).toBeVisible();
  await expect(page.getByLabel('Extra files and folders to keep')).toHaveValue('/etc/custom/e2e');

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Extra files and folders to keep')).toHaveValue('/etc/custom/e2e');

  await page.goBack();
  await page.getByRole('dialog', { name: 'Unsaved changes' }).getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Devices' })).toBeVisible();
});
