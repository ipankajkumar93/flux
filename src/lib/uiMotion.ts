// Lightweight smooth sliding highlight controller for sidebar navigation & `.seg` tab bars.
// Uses GPU-composited transforms/dimensions and automatically respects `prefers-reduced-motion`.

function syncOneSeg(seg: HTMLElement) {
  const active = seg.querySelector<HTMLElement>(':scope > button.active');
  let glider = seg.querySelector<HTMLElement>(':scope > .seg-glider');
  if (!active) {
    if (glider) glider.style.opacity = '0';
    return;
  }
  if (!glider) {
    glider = document.createElement('span');
    glider.className = 'seg-glider';
    glider.setAttribute('aria-hidden', 'true');
    // Prepend cleanly so button DOM siblings stay predictable; position:absolute keeps it out of flex flow.
    glider.style.opacity = '0';
    seg.prepend(glider);
    // Position first without transition so initial page paint doesn't animate from (0,0)
    const prevT = glider.style.transition;
    glider.style.transition = 'none';
    placeGlider(glider, active);
    void glider.offsetWidth;
    glider.style.transition = prevT;
  } else {
    placeGlider(glider, active);
  }
  glider.style.opacity = '1';
  seg.classList.add('has-glider');
}

function placeGlider(glider: HTMLElement, target: HTMLElement) {
  glider.style.width = `${target.offsetWidth}px`;
  glider.style.height = `${target.offsetHeight}px`;
  glider.style.transform = `translate3d(${target.offsetLeft}px, ${target.offsetTop}px, 0)`;
}

/** Observe all `.seg` tab bars within `rootEl` (usually `<main>`) and glide their active outline pill. */
export function attachSegGliders(rootEl: HTMLElement): () => void {
  let raf = 0;
  const syncAll = () => {
    raf = 0;
    rootEl.querySelectorAll<HTMLElement>('.seg').forEach(syncOneSeg);
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(syncAll);
  };

  schedule();

  const mo = new MutationObserver((records) => {
    for (const r of records) {
      if ((r.target as HTMLElement)?.classList?.contains('seg-glider')) continue;
      if (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every((n) => (n as HTMLElement)?.classList?.contains('seg-glider'))) continue;
      schedule();
      return;
    }
  });
  mo.observe(rootEl, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
  ro?.observe(rootEl);
  window.addEventListener('resize', schedule);

  return () => {
    if (raf) cancelAnimationFrame(raf);
    mo.disconnect();
    ro?.disconnect();
    window.removeEventListener('resize', schedule);
  };
}

/** Position a sidebar `<span class="nav-glider">` directly over the active `.nav-item.active` button. */
export function syncNavGlider(navEl: HTMLElement | undefined, gliderEl: HTMLElement | undefined, instant = false) {
  if (!navEl || !gliderEl) return;
  const active = navEl.querySelector<HTMLElement>('.nav-item.active');
  if (!active) {
    gliderEl.style.opacity = '0';
    return;
  }
  const navRect = navEl.getBoundingClientRect();
  const actRect = active.getBoundingClientRect();
  const top = actRect.top - navRect.top + navEl.scrollTop;
  const left = actRect.left - navRect.left;

  const apply = () => {
    gliderEl.style.width = `${actRect.width}px`;
    gliderEl.style.height = `${actRect.height}px`;
    gliderEl.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    gliderEl.style.opacity = '1';
  };

  if (instant || gliderEl.style.opacity === '0' || !gliderEl.style.width) {
    const prev = gliderEl.style.transition;
    gliderEl.style.transition = 'none';
    apply();
    void gliderEl.offsetWidth;
    gliderEl.style.transition = prev;
  } else {
    apply();
  }
}

/** Move a modal/overlay element to document.body so ancestor animations/transforms never clip fixed positioning. */
export function portal(node: HTMLElement) {
  if (typeof document !== 'undefined') document.body.appendChild(node);
  return {
    destroy() {
      if (node.parentNode) node.parentNode.removeChild(node);
    }
  };
}

/** Sync icon badge + semantic background tint beside every `.page-head h1` inside `rootEl`. */
export function attachPageHeadIcons(
  rootEl: HTMLElement,
  resolveVisual: (pageId: string) => { icon: string; tone: string }
): () => void {
  const syncHead = () => {
    const pageId = rootEl.getAttribute('data-page-id') || '';
    if (!pageId) return;
    const { icon, tone } = resolveVisual(pageId);
    const sig = `${pageId}:${icon}:${tone}`;

    rootEl.querySelectorAll<HTMLElement>('.page-head h1').forEach((h1) => {
      if (h1.dataset.fluxBadge === sig && h1.querySelector(':scope > .page-ic')) return;
      h1.dataset.fluxBadge = sig;

      let wrap = h1.querySelector<HTMLElement>(':scope > .page-title-txt');
      if (!wrap) {
        wrap = document.createElement('span');
        wrap.className = 'page-title-txt';
        const nodes = [...h1.childNodes].filter(
          (n) => !(n instanceof HTMLElement && n.classList.contains('page-ic'))
        );
        for (const n of nodes) wrap.appendChild(n);
        h1.appendChild(wrap);
      }

      let badge = h1.querySelector<HTMLElement>(':scope > .page-ic');
      if (!badge) {
        badge = document.createElement('span');
        badge.setAttribute('aria-hidden', 'true');
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        svg.appendChild(use);
        badge.appendChild(svg);
        h1.prepend(badge);
      }
      badge.className = `page-ic hcard-ic tone-${tone}`;
      const useEl = badge.querySelector('use');
      if (useEl) useEl.setAttribute('href', `#${icon}`);
    });
  };

  syncHead();
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes' && r.target === rootEl && r.attributeName === 'data-page-id') {
        syncHead();
        return;
      }
      if (r.type === 'childList') {
        const added = [...r.addedNodes];
        if (added.some((n) => n instanceof HTMLElement && (n.matches('.page-head, .page-enter') || n.querySelector('.page-head h1')))) {
          syncHead();
          return;
        }
      }
    }
  });
  mo.observe(rootEl, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-page-id'] });

  return () => mo.disconnect();
}
