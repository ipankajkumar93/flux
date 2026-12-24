// Tab semantics for `.seg` strips that switch views (HIL HW-9): role=tablist / tab, aria-selected
// that follows the `.active` button, a roving tabindex and arrow-key focus (WAI-ARIA tabs, manual
// activation: arrows move focus, Enter/Space activates natively). Value pickers (`role="group"`) must
// not use this.

/** The parts of a button the strip needs (lets the sync logic be tested without a DOM). */
export interface TabLike {
  classList: { contains(c: string): boolean };
  getAttribute(k: string): string | null;
  setAttribute(k: string, v: string): void;
}

/** Marks each button as a tab; the `.active` one is selected and the only one in the tab order. */
export function syncTabs(tabs: TabLike[]): void {
  const activeIdx = tabs.findIndex((t) => t.classList.contains('active'));
  tabs.forEach((t, i) => {
    const selected = i === activeIdx;
    if (t.getAttribute('role') !== 'tab') t.setAttribute('role', 'tab');
    if (t.getAttribute('aria-selected') !== String(selected)) t.setAttribute('aria-selected', String(selected));
    // No active tab (yet): keep the first one reachable by keyboard.
    const idx = selected || (activeIdx < 0 && i === 0) ? '0' : '-1';
    if (t.getAttribute('tabindex') !== idx) t.setAttribute('tabindex', idx);
  });
}

/** Index to focus for an arrow/Home/End key, or -1 when the key is not a tab-strip key. */
export function nextTabIndex(key: string, current: number, count: number): number {
  if (count <= 0) return -1;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return -1;
  }
}

/** Svelte action: `<div class="seg" use:tabStrip={label}>` over a row of view-switching buttons. */
export function tabStrip(node: HTMLElement, label?: string) {
  const buttons = () => Array.from(node.querySelectorAll<HTMLButtonElement>(':scope > button'));
  const sync = () => syncTabs(buttons());
  const setLabel = (l?: string) => {
    if (l) node.setAttribute('aria-label', l);
  };
  node.setAttribute('role', 'tablist');
  setLabel(label);
  sync();
  // The screen toggles `.active` and adds/removes buttons (e.g. one per radio): follow it.
  const mo = new MutationObserver(sync);
  mo.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  const onKey = (e: KeyboardEvent) => {
    const list = buttons().filter((b) => !b.disabled);
    const cur = list.indexOf(document.activeElement as HTMLButtonElement);
    if (cur < 0) return;
    const next = nextTabIndex(e.key, cur, list.length);
    if (next < 0) return;
    e.preventDefault();
    list[next]?.focus();
  };
  node.addEventListener('keydown', onKey);
  return {
    update: setLabel,
    destroy() {
      mo.disconnect();
      node.removeEventListener('keydown', onKey);
    }
  };
}
