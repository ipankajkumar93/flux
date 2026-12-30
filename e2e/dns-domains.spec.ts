// Local Network > DNS & Local Names > Allowed domains (HW-77): exceptions from the DNS rebind protection.
import { expect, test } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

test('allowed domains: added, kept after saving, a wrong one refused, off without the protection', async ({
  page
}, info) => {
  await signIn(page, '#local-network/dns-local-names');
  const box = page.getByRole('textbox', { name: 'Allowed domains' });
  await box.fill('home.example');
  await box.press('Enter');
  await box.fill('a-very-long-name-of-a-domain.with-many-parts.example.org');
  await box.press('Enter');
  await expect(page.getByRole('button', { name: 'Remove home.example' })).toBeVisible();
  expect(await cardOverflow(page)).toEqual([]);
  if (process.env.SHOT_DIR) {
    await page.locator('.toast').evaluateAll((l) => l.forEach((t) => t.remove()));
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOT_DIR}/dns-${info.project.name}.png` });
  }
  await page.getByRole('button', { name: 'Save DNS' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'DNS settings saved' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Remove home.example' })).toBeVisible();

  await box.fill('192.168.1.5');
  await box.press('Enter');
  await page.getByRole('button', { name: 'Save DNS' }).click();
  await expect(page.locator('.toast').filter({ hasText: '"192.168.1.5" is not a valid domain name.' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove 192.168.1.5' }).click();

  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 }); // on a phone it lies over the switch
  await page.getByRole('checkbox', { name: 'DNS rebind protection' }).uncheck({ force: true });
  await expect(box).toBeDisabled();
  await expect(page.getByText('Not needed while the protection is off.')).toBeVisible();
});
