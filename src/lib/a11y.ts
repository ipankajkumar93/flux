// Accessible names for form controls laid out as `.form-row > .lbl + .ctl` (the common Flux row):
// the visible row label already describes the control, so screen readers get that same text.
// Controls with a real <label>, aria-label or aria-labelledby are never touched.

const CONTROLS = 'input:not([type=hidden]), select, textarea';

/**
 * Whether a wrapping/associated <label> actually names its control. A toggle switch's
 * `<label class="toggle">` holds only the input and two decorative spans: no name (U-X2).
 */
export function labelGivesName(label: Pick<Element, 'getAttribute' | 'textContent'>): boolean {
  return Boolean(label.getAttribute('aria-label') || label.getAttribute('aria-labelledby') || (label.textContent || '').trim());
}

function hasName(el: Element): boolean {
  if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')) return true;
  const labels = (el as HTMLInputElement).labels;
  return Boolean(labels && Array.from(labels).some(labelGivesName));
}

/** Parts of a row label that are not its name: help icons, hints and live status like a strength meter (HIL HW-2). */
export const ROW_LABEL_EXTRAS = '.help, button, small, .strength, .statechip, [aria-hidden="true"]';

/** Visible text of the row label, without help-icon text or live status. */
export function rowLabelText(lbl: Element | null): string {
  if (!lbl) return '';
  const copy = lbl.cloneNode(true) as Element;
  copy.querySelectorAll(ROW_LABEL_EXTRAS).forEach((n) => n.remove());
  return (copy.textContent || '').replace(/\s+/g, ' ').trim();
}

export function nameFormRowControls(root: ParentNode): number {
  let named = 0;
  root.querySelectorAll(CONTROLS).forEach((el) => {
    if (hasName(el)) return;
    const text = rowLabelText(el.closest('.form-row')?.querySelector('.lbl') ?? null);
    if (text) { el.setAttribute('aria-label', text); named++; }
  });
  return named;
}

/** Svelte action: keeps naming row controls as pages render (batched per animation frame). */
export function autoLabelFormRows(node: HTMLElement) {
  let queued = false;
  const run = () => { queued = false; nameFormRowControls(node); };
  const obs = new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(run); } });
  obs.observe(node, { childList: true, subtree: true });
  run();
  return { destroy: () => obs.disconnect() };
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Where Tab should go inside a modal: wraps from the last control to the first (and back with
 * Shift+Tab), and pulls focus back in if it is outside. Returns null when the browser's own move
 * is fine. Pure so it can be tested without a DOM.
 */
export function trapTarget<T>(focusables: readonly T[], current: T | null, shift: boolean): T | null {
  if (!focusables.length) return null;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const i = current == null ? -1 : focusables.indexOf(current);
  if (i === -1) return shift ? last : first;
  if (shift && i === 0) return last;
  if (!shift && i === focusables.length - 1) return first;
  return null;
}

/**
 * The control a dialog was opened from: the control clicked a moment ago (a mouse click does not
 * focus a button in Safari/iOS, so focus may still sit on an older control), else the focused
 * element (dialogs opened from the keyboard, e.g. a shortcut).
 */
export function pickOpener<T>(active: T | null, body: T | null, lastClicked: T | null, clickedAgoMs: number): T | null {
  if (lastClicked && clickedAgoMs <= 1000) return lastClicked;
  return active && active !== body ? active : null;
}

let lastClicked: HTMLElement | null = null;
let lastClickedAt = 0;
if (typeof document !== 'undefined') {
  document.addEventListener(
    'click',
    (e) => {
      const t = e.target instanceof Element ? e.target.closest('button, a[href], [role="button"], [tabindex]') : null;
      if (t instanceof HTMLElement) {
        lastClicked = t;
        lastClickedAt = Date.now();
      }
    },
    true
  );
}

/**
 * Svelte action for every `aria-modal` dialog (U-X4): moves focus into the dialog when it has not
 * placed it itself, keeps Tab inside it and, when it closes, returns focus to the control that
 * opened it (WCAG 2.4.3).
 */
export function dialogFocus(node: HTMLElement) {
  const opener = pickOpener(document.activeElement as HTMLElement | null, document.body, lastClicked, Date.now() - lastClickedAt);
  queueMicrotask(() => {
    if (!node.isConnected || node.contains(document.activeElement)) return;
    if (!node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1');
    node.focus({ preventScroll: true });
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
    const next = trapTarget(items, document.activeElement as HTMLElement | null, e.shiftKey);
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };
  document.addEventListener('keydown', onKey, true);
  return {
    destroy() {
      document.removeEventListener('keydown', onKey, true);
      if (opener && opener !== document.body && opener.isConnected && !node.contains(opener)) {
        opener.focus({ preventScroll: true });
      }
    }
  };
}
