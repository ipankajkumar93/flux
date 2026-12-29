import { test, expect } from '@playwright/test';
import { signIn } from './helpers';

test('This Router: Internet and System groups, every value lined up, nothing cut off', async ({ page }) => {
  await signIn(page, '#overview');
  const card = page.locator('.panel.detail');
  await expect(card.getByRole('heading', { level: 3 })).toHaveText(['Internet', 'System']);
  await expect(card).toContainText('192.168.0.1 – 192.168.0.254');
  await expect(card).not.toContainText('Storage'); // the System card shows it
  for (const group of await card.locator('dl').all()) {
    const lefts = await group
      .locator('dd')
      .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    expect(new Set(lefts).size, 'one value column').toBe(1);
  }
  const past = await card.evaluate((el) => {
    const right = el.getBoundingClientRect().right;
    return [...el.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > right + 1).length;
  });
  expect(past, 'nothing sticks out of the card').toBe(0);
});

test('Health card: no label is cut off', async ({ page }) => {
  await signIn(page, '#overview');
  const labels = page.locator('.hl-row > span');
  await expect(labels.first()).toHaveText('Scanned', { timeout: 20_000 }); // after the first scan
  const cut = await labels.evaluateAll((els) =>
    els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent)
  );
  expect(cut).toEqual([]);
});
