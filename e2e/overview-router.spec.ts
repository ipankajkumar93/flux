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

test('Topology: an access point that is off is named, without a flow and without a device count', async ({ page }) => {
  await signIn(page, '?apoff=1#overview');
  const topo = page.locator('svg.topo');
  const hub = topo.getByRole('button', { name: /^Beacons — / });
  await expect(hub).toContainText('1 offline', { timeout: 20_000 });
  await hub.click();
  const off = topo.getByRole('button', { name: /AP\) — Offline$/ });
  await expect(off).toHaveCount(1);
  await expect(off).toContainText('Offline');
  await expect(off.locator('.beacon-cnt')).toHaveCount(0);
  await expect(topo.getByRole('button', { name: /AP\) — \d+ devices$/ }).first()).toBeVisible();
  if (process.env.SHOT_DIR)
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await topo.scrollIntoViewIfNeeded();
      await page.waitForTimeout(800);
      await page
        .locator('.mapwrap')
        .screenshot({ path: `${process.env.SHOT_DIR}/topo-${test.info().project.name}-${theme}.png` });
    }
});

test('Topology: with every access point on, nothing says offline', async ({ page }) => {
  await signIn(page, '#overview');
  const hub = page.locator('svg.topo').getByRole('button', { name: /^Beacons — / });
  await expect(hub).toBeVisible({ timeout: 20_000 });
  await expect(hub).not.toContainText('offline');
});

test('the cards at the top: System before Security and Health', async ({ page }) => {
  await signIn(page, '#overview');
  await expect(page.locator('.home-cards .hcard-title')).toHaveText([
    'Internet',
    'Wi-Fi',
    'Devices',
    'Speed',
    'System',
    'Security',
    'Health'
  ]);
});
