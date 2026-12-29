// Row colours and fixed columns must not paint over the rounded bottom corners of their card.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const PAGES = [
  'overview',
  'devices',
  'channel-scanner',
  'mesh-wi-fi',
  'live-monitor',
  'speed-uptime',
  'usage-history',
  'upnp',
  'firewall-offload',
  'access-map',
  'services-tasks',
  'software',
  'system-log'
];

test('tables stay inside the rounded corners of their card', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  // As if every row were hovered or selected.
  await page.addStyleTag({ content: '.clients tbody tr{background:red !important}' });
  const found: string[] = [];
  let tables = 0;
  for (const id of PAGES) {
    await page.evaluate((h) => (location.hash = h), id);
    await expect(page.locator('.main h1').first(), id).toBeVisible();
    await page.waitForTimeout(900);
    const r = await page.evaluate(() => {
      const bad: string[] = [];
      let flush = 0;
      for (const table of document.querySelectorAll('.main .panel table')) {
        const card = table.closest('.panel')!;
        const c = card.getBoundingClientRect();
        const t = table.getBoundingClientRect();
        if (!t.height || Math.abs(c.bottom - t.bottom) > 3) continue;
        flush++;
        const radius = parseFloat(getComputedStyle(card).borderBottomLeftRadius);
        let clipped = false;
        for (let el = table.parentElement; el && el !== card; el = el.parentElement) {
          const s = getComputedStyle(el);
          const round = Math.min(parseFloat(s.borderBottomLeftRadius), parseFloat(s.borderBottomRightRadius));
          if (s.overflowX !== 'visible' && round >= radius - 2) clipped = true;
        }
        if (!clipped) bad.push(card.querySelector('h2')?.textContent ?? '?');
      }
      return { bad, flush };
    });
    tables += r.flush;
    found.push(...r.bad.map((b) => `#${id}: ${b}`));
  }
  expect(found).toEqual([]);
  expect(tables).toBeGreaterThan(0);
});

test('Access Map: the chosen row is tinted from the first cell to the last', async ({ page }) => {
  await signIn(page, '#access-map');
  const row = page.locator('tr.am-sel');
  await expect(row).toHaveCount(1);
  const colours = await row
    .locator('th, td')
    .evaluateAll((cells) => cells.map((c) => getComputedStyle(c).backgroundColor));
  expect(new Set(colours).size).toBe(1);
});
