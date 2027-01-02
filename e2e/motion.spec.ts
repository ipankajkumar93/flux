// What opens comes in smoothly: once (never a part inside a part that is moving too), in the right place, and a window
// that closes is gone at once for the keyboard, with only a picture of it fading out.
import { expect, test, type Page } from '@playwright/test';
import { signIn, watchErrors } from './helpers';

/** Notes every animation of the opening kind, and the ones whose parent was moving at the same moment. */
async function record(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { moves: string[]; double: string[] };
    w.moves = [];
    w.double = [];
    const moving = (el: Element) =>
      el
        .getAnimations()
        .some(
          (a) =>
            a instanceof CSSAnimation &&
            (a.animationName === 'flux-reveal' || a.animationName === 'flux-in') &&
            !/^0(px)?( 0(px)?)?$/.test(getComputedStyle(el).getPropertyValue('--in-move').trim())
        );
    const name = (el: Element) => el.tagName.toLowerCase() + '.' + [...el.classList].join('.');
    document.addEventListener(
      'animationstart',
      (e) => {
        if (!/^flux-(in|reveal)$/.test(e.animationName) || !(e.target instanceof Element)) return;
        w.moves.push(name(e.target));
        if (!moving(e.target)) return;
        for (let p = e.target.parentElement; p; p = p.parentElement)
          if (moving(p)) w.double.push(`${name(e.target)} in ${name(p)}`);
      },
      true
    );
  });
}
const moves = (page: Page) => page.evaluate(() => (window as unknown as { moves: string[] }).moves.splice(0));
const double = (page: Page) => page.evaluate(() => (window as unknown as { double: string[] }).double);
const settle = (page: Page) => page.waitForTimeout(600);

test('pages, tabs and sub tabs fade in, and nothing moves twice', async ({ page }) => {
  await record(page);
  const errors = watchErrors(page);
  await signIn(page, '#overview');
  for (const route of [
    'main-wi-fi',
    'devices',
    'local-network',
    'internet',
    'administration',
    'vpn',
    'beacons',
    'firewall',
    'led-config'
  ]) {
    await settle(page);
    await moves(page);
    await page.evaluate((r) => (location.hash = r), route);
    await settle(page);
    expect((await moves(page)).length, `${route} fades in`).toBeGreaterThan(0);
    const other = page
      .locator('.main .seg[role=tablist] button:not(.active):not(:disabled)')
      .filter({ visible: true })
      .last();
    if (!(await other.count())) continue;
    await other.click();
    await settle(page);
    expect((await moves(page)).length, `another tab of ${route} fades in`).toBeGreaterThan(0);
  }
  expect(await double(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test('a help text opens where it stays', async ({ page, hasTouch }) => {
  await signIn(page, '#administration');
  const help = page.locator('.main').getByRole('button', { name: 'Help', exact: true }).first();
  await help.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await settle(page);
  await page.evaluate(() => {
    const w = window as unknown as { boxes: { x: number; y: number }[] };
    w.boxes = [];
    const look = () => {
      const r = document.querySelector('.help-float')?.getBoundingClientRect();
      if (r) w.boxes.push({ x: r.x, y: r.y });
      requestAnimationFrame(look);
    };
    look();
  });
  await (hasTouch ? help.tap() : help.hover());
  await settle(page);
  const boxes = await page.evaluate(() => (window as unknown as { boxes: { x: number; y: number }[] }).boxes);
  const end = boxes.at(-1)!;
  expect(Math.max(...boxes.map((b) => Math.abs(b.x - end.x)))).toBeLessThanOrEqual(1);
  expect(Math.max(...boxes.map((b) => Math.abs(b.y - end.y)))).toBeLessThanOrEqual(4);
});

test('search: closed at once, only a picture of it fades', async ({ page }) => {
  await signIn(page, '#overview');
  await record(page);
  const errors = watchErrors(page);
  const dialog = page.getByRole('dialog', { name: 'Search Flux' });
  await page.keyboard.press('Control+k');
  await expect(dialog).toBeVisible();
  await settle(page);
  const after = await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document
      .querySelector('.cmdbox input')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return new Promise<{ dialogs: number; picture: boolean; inert: boolean; ids: number }>((done) =>
      setTimeout(() => {
        const picture = document.querySelector<HTMLElement>('.flux-closing');
        done({
          dialogs: document.querySelectorAll('[role=dialog]').length,
          picture: Boolean(picture),
          inert: picture?.inert ?? false,
          ids: picture?.querySelectorAll('[id]').length ?? -1
        });
      }, 30)
    );
  });
  expect(after).toEqual({ dialogs: 0, picture: true, inert: true, ids: 0 });
  await expect(page.locator('.flux-closing')).toHaveCount(0);
  await page.keyboard.press('Control+k'); // opens again right away
  await expect(dialog).toBeVisible();
  expect(errors).toEqual([]);
});

test('search closed and opened again in the same moment: only one of it', async ({ page }) => {
  await signIn(page, '#overview');
  const dialog = page.getByRole('dialog', { name: 'Search Flux' });
  await page.keyboard.press('Control+k');
  await expect(dialog).toBeVisible();
  const key = (k: string, ctrlKey = false) => ({ k, ctrlKey });
  const seen = await page.evaluate(
    async ([close, open]) => {
      const press = (x: { k: string; ctrlKey: boolean }) =>
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent('keydown', { key: x.k, ctrlKey: x.ctrlKey, bubbles: true })
        );
      const count = () => document.querySelectorAll('.cmd-in input').length;
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      press(close!);
      await wait(20);
      const fading = document.querySelectorAll('.flux-closing').length;
      press(open!);
      await wait(20);
      return { fading, inputs: count() };
    },
    [key('Escape'), key('k', true)]
  );
  expect(seen).toEqual({ fading: 1, inputs: 1 });
});

test.describe('less motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });
  test('nothing fades out, everything still opens', async ({ page }) => {
    await signIn(page, '#overview');
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: 'Search Flux' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(await page.locator('.flux-closing').count()).toBe(0);
  });
});
