// Usage History chart: the same bars and tooltip as Speed & Uptime, and a calm daily view.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test('usage chart: side-by-side bars, tooltip, few dates in the daily view, newest day in view', async ({ page }) => {
  await signIn(page, '#usage-history');
  const chart = page.getByRole('group', { name: 'Data used per period' });
  const cols = chart.getByRole('button');
  await expect(cols).toHaveCount(28);
  await expect(chart.locator('.hint').filter({ hasText: /\d/ })).toHaveCount(6);
  await chart.evaluate((el) => el.scrollIntoView({ block: 'center' })); // down the page only, not along the chart
  await expect(cols.last()).toBeInViewport({ ratio: 0.9 });

  const dn = await cols.last().locator('i.dn').last().boundingBox();
  const up = await cols.last().locator('i.up').last().boundingBox();
  expect(up!.x, 'upload stands beside download').toBeGreaterThanOrEqual(dn!.x + dn!.width);

  await cols.last().focus();
  const tip = cols.last().getByRole('tooltip');
  await expect(tip).toBeVisible();
  await expect(tip).toContainText('Download');
  await expect(tip).toContainText('Upload');

  await page.getByRole('tab', { name: 'Weekly' }).click();
  for (const col of await cols.all()) await expect(col.locator(':scope > b')).toHaveText(/\d (MB|GB|TB)$/);
});

test('usage chart: no tooltip is cut off, also in a scrolled chart', async ({ page }) => {
  await signIn(page, '#usage-history');
  const chart = page.getByRole('group', { name: 'Data used per period' });
  await expect(chart.getByRole('button')).toHaveCount(28);
  const cut = await chart.evaluate(async (el) => {
    const box = el.getBoundingClientRect();
    const bad: string[] = [];
    let seen = 0;
    for (const col of el.querySelectorAll('button')) {
      const c = col.getBoundingClientRect();
      if (c.left < box.left || c.right > box.right) continue;
      col.focus({ preventScroll: true });
      await new Promise((r) => requestAnimationFrame(r));
      const tip = col.querySelector('[role=tooltip]')!.getBoundingClientRect();
      seen++;
      if (tip.width === 0 || tip.left < box.left - 1 || tip.right > box.right + 1) bad.push(col.textContent ?? '');
    }
    return { bad, seen };
  });
  expect(cut.seen).toBeGreaterThan(5);
  expect(cut.bad).toEqual([]);
});
