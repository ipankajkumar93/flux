// Lightweight smooth sliding highlight controller for sidebar navigation & `.seg` tab bars.
// Uses GPU-composited transforms/dimensions and automatically respects `prefers-reduced-motion`.

const lastActiveTab = new WeakMap<HTMLElement, HTMLElement>();

/** Blocks that came into the page since the last frame, in order. */
type Arrived = readonly HTMLElement[];

const isOpening = (a: Animation) => 'animationName' in a && /^flux-(in|reveal)$/.test(String(a.animationName)) && a.playState === 'running';

/**
 * Fades a block in, unless it is already moving, with the page or a part around it. The styles do this by themselves for
 * the parts of a page; this is for what changes deeper inside.
 */
function reveal(el: HTMLElement) {
  if (el.matches('.overlay, .drawer-back, .page-enter, .seg, script, style')) return; // these come in by themselves
  for (let at: Element | null = el; at; at = at.parentElement) if (at.getAnimations().some(isOpening)) return;
  el.classList.remove('flux-reveal');
  void el.offsetWidth; // starts it again on a block that stays
  el.classList.add('flux-reveal');
}

/** Another tab was chosen: fade in what it brought, or the part below the tabs when that only changed inside. */
function revealTab(seg: HTMLElement, arrived: Arrived) {
  const fresh = arrived.filter((el) => el.parentElement === seg.parentElement);
  if (fresh.length) return fresh.forEach(reveal);
  // A choice inside a form is not a tab; tabs can sit in a header of their own, above what they switch.
  if (seg.getAttribute('role') !== 'tablist') return;
  for (let at: Element | null = seg; at && !at.matches('.page-enter, .main'); at = at.parentElement) {
    let sib = at.nextElementSibling;
    while (sib?.matches('.seg, script, style')) sib = sib.nextElementSibling;
    if (sib?.matches('.page-enter')) return; // comes in by itself
    if (sib instanceof HTMLElement) return reveal(sib);
  }
}

/** "Loading…" (Loading.svelte) made way for the real thing: the blocks that took its place. A title that was there stays. */
export function afterLoading(records: readonly Pick<MutationRecord, 'target' | 'addedNodes' | 'removedNodes'>[]): HTMLElement[] {
  const isEl = (n: Node): n is HTMLElement => n.nodeType === 1;
  const places = new Set(
    records.filter((r) => [...r.removedNodes].some((n) => isEl(n) && (n.matches('.loading-box') || n.querySelector('.loading-box')))).map((r) => r.target)
  );
  if (!places.size) return [];
  return records
    .filter((r) => places.has(r.target))
    .flatMap((r) => [...r.addedNodes].filter(isEl))
    .filter((el) => !el.matches('.loading-box, .page-head') && !el.querySelector('.loading-box'));
}

function syncOneSeg(seg: HTMLElement, arrived: Arrived) {
  const active = seg.querySelector<HTMLElement>(':scope > button.active');
  let glider = seg.querySelector<HTMLElement>(':scope > .seg-glider');
  if (!active) {
    if (glider) glider.style.opacity = '0';
    return;
  }
  const prevActive = lastActiveTab.get(seg);
  lastActiveTab.set(seg, active);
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
    if (prevActive && prevActive !== active) revealTab(seg, arrived);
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
  let arrived: HTMLElement[] = [];
  const syncAll = () => {
    raf = 0;
    const fresh = arrived.filter((el) => el.isConnected);
    arrived = [];
    rootEl.querySelectorAll<HTMLElement>('.seg').forEach((seg) => syncOneSeg(seg, fresh));
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(syncAll);
  };

  schedule();

  const mo = new MutationObserver((records) => {
    afterLoading(records).forEach(reveal);
    for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement) arrived.push(n);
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

const lessMotion = () => typeof matchMedia !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches;
const CLOSING_MS = 130;

/**
 * Svelte action for a window over the page (dialog, drawer, search): when it closes, a picture of it fades out.
 * The real one is gone at once, so focus, keys and the state of the page never wait for the animation, and a window
 * that opens in the same moment is the only one. The picture cannot be clicked, focused or read out.
 */
export function closing(node: HTMLElement) {
  // Opened again while the last one still fades: never two of the same window.
  const kind = node.classList[0];
  if (kind) for (const old of document.querySelectorAll(`.flux-closing.${CSS.escape(kind)}`)) old.remove();
  let scrolled: { el: Element; top: number } | null = null;
  const onScroll = (e: Event) => {
    if (e.target instanceof Element) scrolled = { el: e.target, top: e.target.scrollTop };
  };
  node.addEventListener('scroll', onScroll, true);
  return {
    destroy() {
      if (lessMotion()) return;
      const all = [node, ...node.querySelectorAll('*')];
      const picture = node.cloneNode(true) as HTMLElement;
      const copies = [picture, ...picture.querySelectorAll('*')];
      for (const [i, el] of copies.entries()) {
        for (const name of ['id', 'role', 'for', 'name', 'aria-modal', 'aria-live', 'aria-labelledby']) el.removeAttribute(name);
        // What was typed is not part of a copy; a password stays out of it.
        const from = all[i];
        if (from instanceof HTMLInputElement && el instanceof HTMLInputElement && from.type !== 'password' && from.type !== 'file') el.value = from.value;
      }
      picture.inert = true;
      picture.setAttribute('aria-hidden', 'true');
      picture.classList.add('flux-closing');
      document.body.appendChild(picture);
      const at = scrolled ? copies[all.indexOf(scrolled.el)] : undefined;
      if (at && scrolled) at.scrollTop = scrolled.top;
      setTimeout(() => picture.remove(), CLOSING_MS);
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
