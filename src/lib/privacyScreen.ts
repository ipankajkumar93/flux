// Blurs private values on the whole page while the eye in the top bar is closed: marks the element that shows one
// with data-private (app.css does the rest). One watcher for every screen, dialog, message and add-on. It runs before
// the browser paints, so a value never flashes up. Nothing is changed but attributes that Svelte does not manage.
import { privacyHidden } from './privacy';
import { isPrivateText, onLearned } from './privacyMatch';

const MARK = 'data-private';
const ALWAYS = 'data-private-always';
const TITLE = 'data-private-title';
const FIELDS = 'input, textarea, select';
/** Our own words only, never router data: the menu, the LuCI guide, option lists (their closed field is checked). */
const SKIP = '.sidebar, .luci-map, option, script, style, symbol';

function checkElement(el: Element | null): void {
  if (!el || el.matches(FIELDS) || el.closest(SKIP)) return;
  // The element's own text as one string: Svelte may split "a:b" over several text nodes.
  let own = '';
  for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) own += n.nodeValue ?? '';
  setMark(el, el.hasAttribute(ALWAYS) || isPrivateText(own));
}

function setMark(el: Element, on: boolean): void {
  if (on !== el.hasAttribute(MARK)) el.toggleAttribute(MARK, on);
}

function checkField(el: Element): void {
  if (el.hasAttribute(ALWAYS)) setMark(el, true);
  else if (el instanceof HTMLSelectElement) setMark(el, isPrivateText(el.selectedOptions[0]?.text ?? ''));
  else if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type !== 'password'))
    setMark(el, isPrivateText(el.value || el.placeholder));
}

/** Tooltips cannot be blurred: a private one is taken off and put back when the eye opens. */
function checkTitle(el: Element): void {
  const title = el.getAttribute('title');
  if (title && isPrivateText(title)) {
    el.setAttribute(TITLE, title);
    el.removeAttribute('title');
  }
}

function checkTree(root: Element): void {
  checkElement(root);
  checkTitle(root);
  for (const el of root.querySelectorAll('*')) {
    if (el.firstChild) checkElement(el);
    if (el.hasAttribute('title')) checkTitle(el);
  }
}

function checkFields(): void {
  document.querySelectorAll(FIELDS).forEach(checkField);
}

function onMutations(list: MutationRecord[]): void {
  for (const m of list) {
    if (m.type === 'characterData') checkElement(m.target.parentElement);
    else if (m.type === 'attributes') checkTitle(m.target as Element);
    else {
      checkElement(m.target as Element);
      m.addedNodes.forEach((n) => n instanceof Element && checkTree(n));
    }
  }
  checkFields();
}

/** Follows the eye for as long as the app runs. Called once, by privacy.ts. */
export function startPrivacyScreen(): void {
  let stop: (() => void) | null = null;
  privacyHidden.subscribe((hidden) => {
    document.documentElement.toggleAttribute('data-privacy', hidden);
    stop?.();
    stop = null;
    if (hidden) {
      stop = watch();
      return;
    }
    document.querySelectorAll(`[${MARK}]`).forEach((el) => el.removeAttribute(MARK));
    document.querySelectorAll(`[${TITLE}]`).forEach((el) => {
      el.setAttribute('title', el.getAttribute(TITLE) ?? '');
      el.removeAttribute(TITLE);
    });
  });
}

function watch(): () => void {
  const all = () => {
    checkTree(document.body);
    checkFields();
  };
  const seen = new MutationObserver(onMutations);
  seen.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['title']
  });
  // A name learned after it was already on screen, and field values, which change without a mutation.
  let frame = 0;
  const soon = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      all();
    });
  };
  const forget = onLearned(soon);
  const events = ['input', 'change', 'click'] as const;
  events.forEach((e) => document.addEventListener(e, soon, true));
  all();
  return () => {
    seen.disconnect();
    forget();
    events.forEach((e) => document.removeEventListener(e, soon, true));
    cancelAnimationFrame(frame);
  };
}
