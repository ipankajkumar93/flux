// Accessible names for form controls laid out as `.form-row > .lbl + .ctl` (the common Flux row):
// the visible row label already describes the control, so screen readers get that same text.
// Controls with a real <label>, aria-label or aria-labelledby are never touched.

const CONTROLS = 'input:not([type=hidden]), select, textarea';

function hasName(el: Element): boolean {
  const labels = (el as HTMLInputElement).labels;
  return Boolean((labels && labels.length) || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'));
}

/** Visible text of the row label, without help-icon text. */
export function rowLabelText(lbl: Element | null): string {
  if (!lbl) return '';
  const copy = lbl.cloneNode(true) as Element;
  copy.querySelectorAll('.help, button, small').forEach((n) => n.remove());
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
