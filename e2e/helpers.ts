import { expect, type Page } from '@playwright/test';

/**
 * E2E_SLOW=6 makes the browser six times slower: GitHub's machines are much slower than a desktop, and a test (or a
 * screen) that depends on speed passes here and fails there. Run it before saying a change is done.
 */
async function slowDown(page: Page): Promise<void> {
  const rate = Number(process.env.E2E_SLOW ?? 1);
  if (rate > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });
}

/** Opens the demo and signs in (the mock router accepts the demo login). */
export async function signIn(page: Page, hash = ''): Promise<void> {
  await slowDown(page);
  await page.goto('/' + hash);
  const button = page.getByRole('button', { name: /^Sign in/ });
  await button.click();
  await expect(page.locator('.main h1').first()).toBeVisible();
}

/** Collects uncaught page errors and console errors for the whole test. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`http ${r.status()}: ${new URL(r.url()).pathname}`);
  });
  page.on('console', (m) => {
    if (m.type() === 'error')
      errors.push(`console: ${m.text()}${m.location().url ? ` (${new URL(m.location().url).pathname})` : ''}`);
  });
  return errors;
}

/**
 * Visible elements that stick out of their card, or of the page, to the right. The page itself clips
 * sideways overflow, so document.scrollWidth alone never sees these. Content of a real scroll area
 * (a table or tab strip that can be swiped) is fine; so is anything hidden for screen readers only.
 */
export async function cardOverflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const main = document.querySelector('.main');
    if (!main) return ['.main is missing'];
    const sticksOut = (el: Element): boolean => {
      const box = el.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1 || getComputedStyle(el).visibility === 'hidden') return false;
      let limit = document.documentElement.clientWidth;
      for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
        const style = getComputedStyle(p);
        const r = p.getBoundingClientRect();
        if (style.position === 'absolute' && r.width <= 1) return false;
        if (/auto|scroll/.test(style.overflowX)) return false;
        if (p.matches('.panel,.tile,.hcard,.mcard')) limit = Math.min(limit, r.right);
      }
      return box.right > limit + 1.5;
    };
    return [...document.querySelectorAll('.topbar, .topbar *, .main *')]
      .filter(sticksOut)
      .slice(0, 3)
      .map(
        (el) =>
          `${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''} "${(el.textContent ?? '').trim().slice(0, 30)}"`
      );
  });
}

/**
 * Buttons and tabs squeezed below their own label (the text spills over its neighbour), and tab or
 * step strips cut off at the bottom. Touch-only rules can cause this, so it runs at every width.
 */
export async function squeezed(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const shown = (el: Element) => {
      const b = el.getBoundingClientRect();
      return b.width > 1 && b.height > 1 && getComputedStyle(el).visibility !== 'hidden';
    };
    const name = (el: Element) => `"${(el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
    // .bar-wrap: chart bars are thinner than their axis label by design (every other label is hidden).
    const out: string[] = [];
    for (const el of document.querySelectorAll('button:not(.bar-wrap), [role=tab], a.btn')) {
      if (!shown(el) || getComputedStyle(el).overflowX !== 'visible') continue;
      const box = el.getBoundingClientRect();
      // Text shortened on purpose (an inner box with overflow hidden) is not a spill.
      const spills = (node: Node): boolean =>
        [...node.childNodes].some((n) => {
          if (n instanceof Element) return getComputedStyle(n).overflowX === 'visible' && spills(n);
          if (n.nodeType !== Node.TEXT_NODE) return false;
          const text = document.createRange();
          text.selectNodeContents(n);
          return [...text.getClientRects()].some(
            (r) => r.width > 1 && (r.right > box.right + 1.5 || r.left < box.left - 1.5)
          );
        });
      if (spills(el) && !el.querySelector('.notif-badge')) out.push(`text spills out of ${name(el)}`);
    }
    for (const el of document.querySelectorAll('.seg, [role=tablist]')) {
      if (shown(el) && el.scrollHeight > el.clientHeight + 1) out.push(`strip cut off: ${name(el)}`);
    }
    return out;
  });
}

/** Buttons, links and fields inside a part that is hidden by clipping: the focus would jump to something unseen. */
export async function hiddenFocus(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll(
      '.main button, .main a[href], .main input, .main select, .main textarea'
    )) {
      if (!(el as HTMLElement).checkVisibility({ visibilityProperty: true })) continue;
      for (let p = el.parentElement; p && !p.matches('.main'); p = p.parentElement) {
        const r = p.getBoundingClientRect();
        if (getComputedStyle(p).position === 'absolute' && r.width <= 1 && r.height <= 1) {
          out.push(`hidden but focusable: ${el.tagName.toLowerCase()}.${el.getAttribute('class') ?? ''}`);
          break;
        }
      }
    }
    return out.slice(0, 3);
  });
}
