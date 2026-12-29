// Live Monitor: the interface tabs are centred; the period and refresh countdown stand at the right of the card header, as on other cards.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('Throughput header: tabs centred, refresh badge at the right edge', async ({ page }) => {
  await signIn(page, '#live-monitor');
  const head = page.locator('.panel-h').filter({ has: page.getByRole('heading', { name: 'Throughput' }) });
  const badge = head.locator('.ar-pill');
  await expect(badge).toBeVisible();
  const gap = await badge.evaluate((el) => {
    const h = el.closest('.panel-h')!;
    return (
      h.getBoundingClientRect().right - parseFloat(getComputedStyle(h).paddingRight) - el.getBoundingClientRect().right
    );
  });
  expect(Math.abs(gap)).toBeLessThanOrEqual(1);

  const tabs = head.getByRole('tablist');
  await expect(tabs).toBeVisible();
  const off = await tabs.evaluate((el) => {
    const t = el.getBoundingClientRect();
    const h = el.closest('.panel-h')!.getBoundingClientRect();
    return t.left + t.width / 2 - (h.left + h.width / 2);
  });
  expect(Math.abs(off), 'interface tabs are centred on the card').toBeLessThanOrEqual(1);
});
