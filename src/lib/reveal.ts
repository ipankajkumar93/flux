// Opens a search result: the page, the tab inside it, then scrolls to the card and marks it.
import { get } from 'svelte/store';
import { rowLabelText } from './a11y';
import { tr } from './i18n';
import { isAdoptedAp } from './meshMembership';
import { GATEWAY_ONLY_PAGES, foldText } from './nav';
import type { SearchEntry } from './search';
import { asOneStep, go, pendingManageBeaconIp } from './stores';
import { toast } from './toast';

const STEP_MS = 100;
/** Time for the page to open; a question about unsaved changes may come first. */
const PAGE_MS = 30_000;
/** Time for the page to read its settings from the router; less when nothing on it changes any more. */
const CONTENT_MS = 10_000;
const QUIET_MS = 3_000;
const MARK_MS = 2_600;

const CARDS = 'h2, h3, h4, h5, h6, .hcard-title';

/** How well a text on the page fits an index label, where "…" stands for a changing part: 3 = same ... 0 = not. */
export function fits(text: string, label: string): number {
  const have = foldText(text).replace(/^[^\p{L}\p{N}]+/u, '');
  const parts = foldText(label)
    .split('…')
    .map((p) => p.trim())
    .filter(Boolean);
  const [first, ...rest] = parts;
  if (!have || !first) return 0;
  // "Active Leases (12)" is "Active Leases".
  if (!rest.length && (have === first || have.replace(/(\s*\(\d+\)|\s+\d+)$/, '') === first)) return 3;
  const at = have.indexOf(first);
  let pos = at + first.length;
  for (const p of rest) {
    pos = have.indexOf(p, pos);
    if (pos < 0) return 0;
    pos += p.length;
  }
  return at === 0 ? 2 : at > 0 && first.length > 5 ? 1 : 0;
}

const onScreen = (el: Element) => el.getClientRects().length > 0 || Boolean(el.closest('details:not([open])'));

function findCard(main: Element, label: string): HTMLElement | null {
  let best: HTMLElement | null = null;
  let score = 0;
  for (const el of main.querySelectorAll<HTMLElement>(CARDS)) {
    const s = fits(rowLabelText(el), label);
    if (s > score && onScreen(el)) {
      best = el;
      score = s;
    }
  }
  return best?.closest<HTMLElement>('.panel, .hcard') ?? best;
}

/** The inner tab strip comes after the page's own, so the last match is the inner one. */
function tabButton(main: Element, label: string): HTMLElement | undefined {
  return [...main.querySelectorAll<HTMLElement>('.seg button')]
    .filter((b) => fits(b.textContent ?? '', label) === 3)
    .at(-1);
}

/** `again` finds the place once more when the page redraws itself after loading (the Mesh Wi-Fi page does). */
function mark(found: HTMLElement, again: () => HTMLElement | null): void {
  let box = found;
  const show = () => {
    if (!box.isConnected) box = again() ?? box;
    for (let d = box.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
    box.classList.add('search-hit');
    // A card taller than the window is shown from its top.
    box.scrollIntoView({
      block: box.offsetHeight > window.innerHeight * 0.7 ? 'start' : 'center',
      behavior: 'instant'
    });
  };
  show();
  if (!box.matches('button, [tabindex]')) {
    box.tabIndex = -1;
    box.addEventListener('blur', () => box.removeAttribute('tabindex'), { once: true });
  }
  box.focus({ preventScroll: true });
  // Cards above it may still be loading and push it away; stop as soon as the user does something.
  const later = [300, 800, 1500].map((ms) => setTimeout(show, ms));
  const stop = () => later.forEach(clearTimeout);
  for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
    window.addEventListener(ev, stop, { once: true, passive: true });
  setTimeout(() => box.classList.remove('search-hit'), MARK_MS);
}

let run = 0;
const wait = () => new Promise<void>((r) => setTimeout(r, STEP_MS));

/** `hint`: say so when the place is not on the page now. */
export async function openResult(e: Pick<SearchEntry, 'page' | 'kind' | 'label' | 'tabs'>, hint = true): Promise<void> {
  const mine = ++run;
  const from = location.hash;
  // The whole jump is one step for Back, however many tabs it opens.
  const press = (b: HTMLElement) => (location.hash === from ? b.click() : asOneStep(() => b.click()));
  go(e.page);
  const page = () => document.querySelector(`main[data-page-id="${e.page}"]`);
  for (let t = 0; !page() && t < PAGE_MS; t += STEP_MS) {
    await wait();
    if (mine !== run) return;
  }
  if (!page()) return; // stayed on the page with unsaved changes
  const todo = [...e.tabs];
  let size = 0;
  let quiet = 0;
  for (let t = 0; t < CONTENT_MS; t += STEP_MS) {
    const main = page();
    if (mine !== run || !main) return; // another search, or the user went elsewhere
    const now = main.querySelectorAll('*').length;
    quiet = now === size ? quiet + STEP_MS : 0;
    size = now;
    if (quiet >= QUIET_MS) break;
    const next = todo[0];
    const tab = next && next !== '+' && next !== '@manage' ? tabButton(main, next) : undefined;
    if (tab) {
      if (!tab.classList.contains('active')) press(tab);
      todo.shift();
      if (e.kind === 't' && !todo.length) return mark(tab, () => tabButton(main, e.label) ?? null);
    } else if (!next || next === '+') {
      const el = findCard(main, e.label);
      if (el) return mark(el, () => findCard(main, e.label));
      const other =
        next && [...main.querySelectorAll('.seg')].at(-1)?.querySelector<HTMLElement>('button.active + button');
      if (other) {
        press(other);
        todo.shift();
      }
    } else if (next === '@manage') break;
    await wait();
  }
  if (!hint || mine !== run || !page() || (get(isAdoptedAp) && e.page in GATEWAY_ONLY_PAGES)) return;
  toast.info(
    e.tabs.includes('@manage')
      ? tr('search.inManage', 'Choose Manage on a router to see “{name}”.', { name: e.label })
      : tr(
          'search.notShown',
          '“{name}” belongs to this page but is not shown right now. It appears after a choice made here.',
          {
            name: e.label
          }
        )
  );
}

/** The card where the root password is set: of this router, or of the access point `ip` (it may ask to sign in first). */
export function openPasswordCard(ip = ''): void {
  if (ip) pendingManageBeaconIp.set(ip);
  void openResult(
    ip
      ? {
          page: 'beacons',
          kind: 'c',
          label: tr('apAdminTab.beaconLoginPassword', 'Beacon Login Password'),
          tabs: [tr('apDetailPage.admin', 'Admin')]
        }
      : { page: 'administration', kind: 'c', label: tr('common.routerPassword', 'Router password'), tabs: [] },
    false
  );
}
