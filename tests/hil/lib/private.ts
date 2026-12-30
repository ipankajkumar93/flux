import type { Page } from '@playwright/test';

/** Addresses and MACs a person could still read while details are hidden (texts, fields and tooltips). */
export const readable = (page: Page) =>
  page.evaluate(() => {
    const priv = /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])|(?<![\w:-])[0-9a-f]{2}(?::[0-9a-f]{2}){5}(?![\w:-])/i;
    const hidden = (el: Element | null) =>
      Boolean(el?.closest('[data-private],[data-private-content],[data-private-always]'));
    const shown = (el: Element) => (el as HTMLElement).checkVisibility?.() ?? true;
    const out: string[] = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const p = n.parentElement;
      if (p && !p.closest('script,style') && priv.test(n.textContent ?? '') && shown(p) && !hidden(p))
        out.push(`text "${n.textContent!.trim().slice(0, 60)}"`);
    }
    for (const el of document.querySelectorAll('[title]'))
      if (priv.test(el.getAttribute('title')!)) out.push(`tooltip "${el.getAttribute('title')!.slice(0, 60)}"`);
    for (const el of document.querySelectorAll('input,textarea'))
      if (priv.test((el as HTMLInputElement).value) && shown(el) && !hidden(el))
        out.push(`field "${(el as HTMLInputElement).value.slice(0, 60)}"`);
    return [...new Set(out)];
  });
