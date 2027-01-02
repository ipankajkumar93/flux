// Everything that loads says so in the same way, in the size of what comes next: no empty card that turns into another.
// Every page comes from the app's own navigation, so a new one is covered by itself (rule: design language, section 11).
import { expect, test, type Page } from '@playwright/test';
import { HUBS, nav } from '../src/lib/nav';
import { signIn } from './helpers';

/** The demo answers after this long, like a busy router. */
const SLOW = 700;
const slow = (page: Page, delayMs: number | null) =>
  page.evaluate((ms) => {
    (globalThis as { __fluxMockFault?: unknown }).__fluxMockFault = ms === null ? null : { delayMs: ms };
  }, delayMs);
const boxes = (page: Page) => page.locator('.main .loading-box');
const cards = (page: Page, sel: string) =>
  page.locator('.main').evaluate(
    (main, s) =>
      [...main.querySelectorAll(s)]
        .filter((el) => !el.parentElement?.closest(s))
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.height >= 8 && r.width >= 8)
        .map((r) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) })),
    sel
  );
const CARD = '.panel, .hcard, .tile, .tbox, .mcard';

const ROUTES = [
  ...new Set([
    ...nav.flatMap((g) => g.items.map((i) => i.id)).filter((id) => !HUBS[id]),
    ...Object.values(HUBS).flatMap((h) => h.tabs.map((t) => t.id))
  ])
];
/** Cards on the screen that say nothing at all. */
const emptyCards = (page: Page) =>
  page
    .locator('.main')
    .evaluate(
      (main, s) =>
        [...main.querySelectorAll<HTMLElement>(s)]
          .filter(
            (el) =>
              el.getBoundingClientRect().height >= 8 &&
              !el.innerText.trim() &&
              !el.querySelector('svg, canvas, input, img') &&
              !el.closest('.loading-box')
          )
          .map((el) => el.className),
      CARD
    );

test('every page shows "Loading…" in cards that have the size and the place of the real ones', async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page, '#diagnostics');
  const wrong: string[] = [];
  for (const id of ROUTES) {
    await page.evaluate(() => (location.hash = 'diagnostics'));
    await expect(page.locator('.main h1').first()).toHaveText('Diagnostics');
    await slow(page, SLOW);
    await page.evaluate((h) => (location.hash = h), id);
    await page.waitForTimeout(450); // what comes in has stopped moving
    for (const c of await emptyCards(page)) wrong.push(`${id}: an empty card (${c}) while it loads`);
    // One look at everything: the next moment it may have ended.
    const now = await page.locator('.main').evaluate((main) => ({
      text: (main as HTMLElement).innerText.trim(),
      boxes: [...main.querySelectorAll<HTMLElement>('.loading-box')].map((b) => ({
        says: b.innerText.includes('…') || b.classList.contains('nothing'),
        // The card is there already, with its title, and only its content loads.
        inside: b.matches('.inline, .line'),
        cards: [...b.querySelectorAll('.loading-card')]
          .map((c) => c.getBoundingClientRect())
          .map((r) => ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }))
      }))
    }));
    if (!now.boxes.length) {
      // Nothing to wait for: the page is there already. A bare title is not.
      if (now.text.length < 120) wrong.push(`${id}: loads and does not say so`);
      await slow(page, null);
      continue;
    }
    if (!now.boxes.every((b) => b.says)) wrong.push(`${id}: a loading box without words`);
    await expect(boxes(page), id).toHaveCount(0, { timeout: 30_000 });
    await slow(page, null);
    await page.waitForTimeout(500);
    const after = await cards(page, CARD);
    const first = now.boxes.flatMap((b) => b.cards)[0];
    if (!first && now.boxes.every((b) => b.inside)) continue;
    if (!first) {
      wrong.push(`${id}: no card while it loads`);
      continue;
    }
    // The first card decides what the eye sees: same place, same width, nearly the same height.
    const real = after.reduce((a, b) =>
      Math.abs(a.y - first.y) + Math.abs(a.x - first.x) <= Math.abs(b.y - first.y) + Math.abs(b.x - first.x) ? a : b
    );
    // 320 px has no shipped sizes of its own (texts wrap more than at 375): only the place.
    const narrow = (page.viewportSize()?.width ?? 0) < 350;
    if (
      Math.abs(real.x - first.x) > 6 ||
      Math.abs(real.y - first.y) > (narrow ? 70 : 30) ||
      Math.abs(real.w - first.w) > 20 ||
      (!narrow && Math.abs(real.h - first.h) > Math.max(40, real.h * 0.2))
    )
      wrong.push(`${id}: loading ${JSON.stringify(first)}, real ${JSON.stringify(real)}`);
  }
  expect(wrong).toEqual([]);
});

test('the second visit has the size of the first one in this browser', async ({ page }) => {
  await signIn(page, '#ipv6');
  await page.waitForTimeout(3000);
  // A home with much more on this page than the demo.
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem('flux-loading-shapes')!) as Record<
      string,
      { h: number; b: number[][] }[]
    >;
    for (const s of all['internet/ipv6']!) {
      s.h = 1234;
      s.b = [[0, 0, 1000, 1234]];
    }
    localStorage.setItem('flux-loading-shapes', JSON.stringify(all));
  });
  await page.evaluate(() => (location.hash = 'diagnostics'));
  await slow(page, SLOW);
  await page.evaluate(() => (location.hash = 'ipv6'));
  await expect(page.locator('.main .loading-card')).toHaveCount(1);
  expect(Math.round((await page.locator('.main .loading-card').boundingBox())!.height)).toBe(1234);
});

test('without a known size only the words are shown, never a made-up card; the same for screen readers', async ({
  page
}) => {
  await page.route('**/*', (r) => r.continue());
  await signIn(page, '#diagnostics');
  await slow(page, SLOW);
  // A width no one measured.
  await page.setViewportSize({ width: 620, height: 800 });
  await page.evaluate(() => (location.hash = 'ipv6'));
  const box = boxes(page).first();
  await expect(box).toBeVisible();
  await expect(box).toHaveAttribute('role', 'status');
  await expect(box).toContainText('Loading…');
});

test('a device opens with "Loading…" in its side window', async ({ page }) => {
  await signIn(page, '#overview');
  await page.evaluate(() => (location.hash = 'devices'));
  await expect(page.locator('.main h1').first()).toHaveText('Devices');
  await page.waitForTimeout(800);
  await slow(page, SLOW);
  await page
    .locator('.main')
    .locator('.devtable tbody tr .hint, .mcard .hint')
    .filter({ visible: true })
    .first()
    .click();
  await expect(page.getByRole('dialog', { name: 'Device details' }).locator('.loading-box')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Device details' }).locator('.loading-box')).toHaveCount(0, {
    timeout: 15_000
  });
});
