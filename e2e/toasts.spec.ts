// Toasts: the whole message is filled with the colour of its status, in light and dark.
import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

const FILLS = {
  success: 'rgb(24, 122, 66)',
  error: 'rgb(181, 56, 56)',
  warning: 'rgb(168, 90, 8)',
  info: 'rgb(31, 86, 201)'
};

for (const theme of ['light', 'dark'])
  test(`a real toast and all four kinds are filled, ${theme}`, async ({ page }, info) => {
    await page.addInitScript((t) => localStorage.setItem('flux-theme', t), theme);
    await signIn(page, '#alerts');
    await page.getByRole('button', { name: 'Send test' }).click();
    const real = page.locator('.toast-success');
    await expect(real).toHaveCSS('background-color', FILLS.success);
    // All kinds: copies of the real one, so the shared styles are checked without causing failures. They sit in
    // their own copy of the stack, because the app removes its stack when the real toast expires.
    await real.evaluate((el, kinds) => {
      const stack = el.parentElement!.cloneNode(false) as HTMLElement;
      for (const k of kinds) {
        const c = el.cloneNode(true) as HTMLElement;
        c.className = `toast toast-${k} copy`;
        stack.append(c);
      }
      document.body.append(stack);
    }, Object.keys(FILLS));
    for (const [kind, fill] of Object.entries(FILLS)) {
      const t = page.locator(`.toast-${kind}.copy`);
      await expect(t).toHaveCSS('background-color', fill);
      for (const part of ['.toast-msg', '.toast-x', 'svg >> nth=0'])
        await expect(t.locator(part)).toHaveCSS('color', 'rgb(255, 255, 255)');
      await t.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished))); // slide-in finished
      const box = (await t.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    }
    if (process.env.SHOT_DIR)
      await page.screenshot({ path: `${process.env.SHOT_DIR}/${theme}-${info.project.name}.png` });
  });
