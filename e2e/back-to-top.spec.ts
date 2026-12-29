import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('Back to top: hidden at the top, shown after scrolling, does not cover the last card', async ({ page }) => {
  await signIn(page, '#overview');
  const main = page.locator('main.main');
  const button = page.getByRole('button', { name: 'Back to top' });
  await expect(main.locator('.panel.detail')).toBeVisible();
  await expect(button).toHaveCount(0);
  await main.evaluate((el) => el.scrollTo({ top: 50, behavior: 'instant' })); // one click of the wheel
  await expect(button).toBeVisible();
  const toBottom = () => main.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
  await expect
    .poll(async () => {
      await toBottom();
      return main.evaluate((el) => {
        const last = [...el.querySelectorAll('.panel, details')].reduce(
          (b, x) => Math.max(b, x.getBoundingClientRect().bottom),
          0
        );
        return last <= document.querySelector('.to-top')!.getBoundingClientRect().top;
      });
    })
    .toBe(true);
  await button.click();
  await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(button).toHaveCount(0);
});

test('messages appear at the top right', async ({ page }) => {
  await signIn(page, '#administration');
  await page.getByRole('button', { name: 'Sync with browser' }).click();
  const toast = page.locator('.toast').first();
  await expect(toast).toBeVisible();
  const box = (await toast.boundingBox())!;
  expect(box.y).toBeLessThan(200);
  expect(page.viewportSize()!.width - (box.x + box.width)).toBeLessThan(30);
});
