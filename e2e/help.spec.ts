// HW-96: on a touch screen one tap opened the help text and closed it again, so it could never be read.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

for (const route of ['overview', 'main-wi-fi', 'administration']) {
  test(`Help opens and closes by tap, mouse and keyboard on ${route}`, async ({ page, hasTouch }, info) => {
    await signIn(page, `#${route}`);
    const help = page.locator('.main').getByRole('button', { name: 'Help', exact: true });
    await expect(help.first()).toBeVisible();
    const tip = page.locator('.help-float');
    for (let i = 0; i < Math.min(await help.count(), 4); i++) {
      const q = help.nth(i);
      if (!(await q.isVisible())) continue;
      await q.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400); // scrolling closes it
      if (hasTouch) {
        await q.tap();
        await expect(tip, `Help ${i} opens`).toBeVisible();
        expect((await tip.innerText()).trim()).not.toBe('');
        const box = (await tip.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
        await page.waitForTimeout(500);
        await expect(tip, 'and stays open').toBeVisible();
        if (process.env.SHOT_DIR && i === 0)
          await page.screenshot({ path: `${process.env.SHOT_DIR}/help-${route}-${info.project.name}.png` });
        await q.tap();
      } else {
        await q.hover();
        await expect(tip, `Help ${i} opens`).toBeVisible();
        await page.mouse.move(0, 0);
      }
      await expect(tip, 'closed').toHaveCount(0);
    }
    if (hasTouch) return;
    await page.keyboard.press('Tab');
    for (let i = 0; i < 90 && !(await tip.count()); i++) await page.keyboard.press('Tab');
    await expect(tip, 'keyboard focus shows it').toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);
  });
}
