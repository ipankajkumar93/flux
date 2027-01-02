// Reading the UI: used by the router crawler (tools/inventory.hil.ts) and the demo crawler (tools/ui-inventory.demo.ts).
// Clicks only tabs and opens <details>; the caller decides about anything else.
import type { Locator, Page } from '@playwright/test';

/** Lazy screens and plugins render after their data loads: wait until the control count holds still. */
export async function settle(page: Page) {
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  const count = () =>
    page
      .locator('.main')
      .locator('button, input, select, textarea')
      .count()
      .catch(() => 0);
  let last = -1;
  let same = 0;
  for (let i = 0; i < 30 && same < 3; i++) {
    const n = await count();
    same = n === last ? same + 1 : 0;
    last = n;
    await page.waitForTimeout(500);
  }
  // Advanced sections are collapsed <details>: open them (no router effect) so their controls count.
  await page
    .locator('.main details:not([open])')
    .evaluateAll((ds) => ds.forEach((d) => ((d as HTMLDetailsElement).open = true)))
    .catch(() => {});
  await page.waitForTimeout(400);
}

export async function tabsIn(page: Page): Promise<Locator[]> {
  const main = page.locator('.main');
  const sel = main.locator(
    '[role="tablist"] button:visible, [role="tablist"] [role="tab"]:visible, [role="tab"]:visible'
  );
  const n = await sel.count();
  const out: Locator[] = [];
  for (let i = 0; i < n; i++) out.push(sel.nth(i));
  return out;
}

/** Every visible control in .main as "kind:name" (button, link, checkbox, radio, select, text field). */
export async function actionsIn(page: Page, root = '.main'): Promise<string[]> {
  const names = await page
    .locator(root)
    .locator(
      'button:visible, a.btn:visible, input:visible, select:visible, textarea:visible, input[type=checkbox], input[type=radio]'
    )
    .evaluateAll((els) =>
      els.map((e, i) => {
        const el = e as HTMLInputElement;
        const kind =
          el.tagName === 'INPUT'
            ? el.type === 'checkbox' || el.type === 'radio'
              ? el.type
              : 'field'
            : el.tagName === 'SELECT'
              ? 'select'
              : el.tagName === 'TEXTAREA'
                ? 'field'
                : el.tagName === 'A'
                  ? 'link'
                  : 'button';
        const lbl = el.labels?.[0]?.innerText || '';
        // Accessible-name sources (approximation of the browser's computation, enough to flag gaps).
        const named = Boolean(
          el.getAttribute('aria-label') ||
          el.getAttribute('aria-labelledby') ||
          lbl.trim() ||
          ((el.tagName === 'BUTTON' || el.tagName === 'A') && (el.innerText.trim() || el.getAttribute('title')))
        );
        if (!named && el.type !== 'hidden') {
          // Where it is: placeholder, else the nearest text around it (to find it in the source).
          const near = (el.closest('.form-row, .gc-top, .panel-h, tr, li, .card, .panel')?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          el.setAttribute('data-hil-unnamed', String(i));
          return `${kind}:?unnamed(${(el.getAttribute('placeholder') || near).slice(0, 60)})`;
        }
        const name = (
          el.getAttribute('aria-label') ||
          (el.tagName === 'BUTTON' || el.tagName === 'A' ? el.innerText : '') ||
          lbl ||
          el.getAttribute('placeholder') ||
          el.getAttribute('title') ||
          el.name ||
          ''
        )
          .trim()
          .replace(/\s+/g, ' ');
        return `${kind}:${name.slice(0, 80)}`;
      })
    );
  // Second opinion on each flagged control from the browser's real accessible-name computation
  // (aria-label on a wrapping <label>, placeholder fallback…): only true gaps stay "?unnamed"; a
  // placeholder-only name is kept but marked, since it disappears once the field has a value.
  const flagged = page.locator(`${root} [data-hil-unnamed]`);
  for (const el of await flagged.all()) {
    const raw = await el.getAttribute('data-hil-unnamed', { timeout: 1000 }).catch(() => null);
    if (raw == null) continue;
    const i = Number(raw);
    const snap = await el.ariaSnapshot({ timeout: 2000 }).catch(() => '');
    const real = snap.match(/^- \w+ "((?:[^"\\]|\\.)+)"/)?.[1];
    const ph = await el.getAttribute('placeholder', { timeout: 1000 }).catch(() => null);
    if (real)
      names[i] = `${names[i]!.split(':')[0]}:${real === ph ? `?placeholder-only(${real})` : real}`.slice(0, 120);
  }
  await flagged.evaluateAll((els) => els.forEach((e) => e.removeAttribute('data-hil-unnamed'))).catch(() => {});
  return [...new Set(names.filter((n) => !n.endsWith(':')))];
}
