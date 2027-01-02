// The size of what comes after "Loading…" (Loading.svelte). Every page, tab and window remembers in this browser how
// large its cards were: only places and sizes, never what was in them. Before the first visit the sizes measured in the
// demo count (loadingShapes.json, made by scripts/loading-shapes.mjs).
import { get } from 'svelte/store';
import measured from './loadingShapes.json';
import { route, routeTab, subPath } from './stores';

/** One card: left and width in thousandths of the available width, top and height in px. */
export type Block = readonly [x: number, y: number, w: number, h: number];
export interface Shape {
  /** The available width it was measured at: another width wraps differently. */
  w: number;
  h: number;
  b: readonly Block[];
  /** From the top of the page's title to here: on a phone the title grows when its buttons come in. */
  t?: number;
}
type Shapes = Record<string, readonly Shape[]>;

const KEY = 'flux-loading-shapes';
const MAX_PLACES = 150;
const MAX_WIDTHS = 3;
const MAX_BLOCKS = 12;
const MAX_HEIGHT = 4000;
/** Widths that differ by less than this are the same layout. */
const SAME = 1.1;
/** A shape of a width further away than this says nothing about this one. */
const USABLE = 1.35;

const apart = (a: number, b: number): number => Math.max(a, b) / Math.max(1, Math.min(a, b));

/** A place from the parts of an address. People can type an address, so only what the name of a tab can hold. */
export const placeOf = (parts: readonly string[]): string =>
  parts
    .filter((p) => /^[a-z0-9.-]{1,40}$/.test(p))
    .slice(0, 4)
    .join('/');

/** The open page, tab and sub tab. */
export const placeNow = (): string => placeOf([get(route), get(routeTab), ...get(subPath)]);

const isNumber = (n: unknown, max: number): n is number => typeof n === 'number' && n >= 0 && n <= max;
function isShape(s: unknown): s is Shape {
  const { w, h, b, t } = (s ?? {}) as Partial<Record<keyof Shape, unknown>>;
  return (
    isNumber(w, 10_000) &&
    isNumber(h, MAX_HEIGHT) &&
    (t === undefined || isNumber(t, MAX_HEIGHT)) &&
    Array.isArray(b) &&
    b.length <= MAX_BLOCKS &&
    b.every(
      (c: unknown) =>
        Array.isArray(c) &&
        c.length === 4 &&
        isNumber(c[0], 1000) &&
        isNumber(c[1], MAX_HEIGHT) &&
        isNumber(c[2], 1000) &&
        isNumber(c[3], MAX_HEIGHT)
    )
  );
}

function remembered(): Record<string, Shape[]> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (typeof raw !== 'object' || raw === null) return {};
    return Object.fromEntries(
      Object.entries(raw).map(([place, list]) => [place, Array.isArray(list) ? list.filter(isShape) : []])
    );
  } catch {
    return {}; // broken or not allowed: as on the first visit
  }
}

/** What to draw for a place at this width; null when nothing fits, then only the words are shown. */
export function shapeFor(place: string, width: number, shipped: Shapes = measured as unknown as Shapes): Shape | null {
  if (width <= 0) return null;
  const seen = remembered();
  // "x:page" is the same as "x" unless its page shows more around it (scripts/loading-shapes.mjs leaves out the copy).
  const plain = place.replace(/:page$/, '');
  for (const list of [seen[place], shipped[place] ?? shipped[plain]]) {
    const best = [...(list ?? [])].sort((a, b) => apart(a.w, width) - apart(b.w, width))[0];
    if (best && apart(best.w, width) <= USABLE) return best;
  }
  return null;
}

export function rememberShape(place: string, shape: Shape): void {
  if (!place || !isShape(shape)) return;
  const all = remembered();
  const others = (all[place] ?? []).filter((s) => apart(s.w, shape.w) > SAME);
  delete all[place]; // the last one used goes to the end, the oldest falls out
  all[place] = [...others, shape].slice(-MAX_WIDTHS);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-MAX_PLACES))));
  } catch {
    // Full or not allowed: the measured sizes stay in use.
  }
}

/** What is drawn as a card of its own. Notices and folded parts come and go, they only take their space. */
const CARD = '.panel, .hcard, .tile, .tbox, .mcard, .loading-card';

function cardsIn(el: Element): Element[] {
  if (el.matches(CARD)) return [el];
  return [...el.children].flatMap(cardsIn);
}

export interface Area {
  left: number;
  width: number;
}
/** The shape of these neighbours; height 0 when nothing came, null when it cannot be seen now. */
export function measure(content: readonly Element[], area: Area): Shape | null {
  const boxes = content.map((el) => el.getBoundingClientRect()).filter((r) => r.height > 0 && r.width > 0);
  if (area.width <= 0) return null;
  if (!boxes.length) return content.length ? null : { w: Math.round(area.width), h: 0, b: [] };
  const top = Math.min(...boxes.map((r) => r.top));
  const h = Math.round(Math.max(...boxes.map((r) => r.bottom)) - top);
  const share = (px: number) => Math.min(1000, Math.max(0, Math.round((px / area.width) * 1000)));
  const b = content
    .flatMap(cardsIn)
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.height >= 8 && r.width >= 8)
    .slice(0, MAX_BLOCKS)
    .map((r): Block => [
      share(r.left - area.left),
      Math.max(0, Math.round(r.top - top)),
      share(r.width),
      Math.round(r.height)
    ]);
  return { w: Math.round(area.width), h: Math.min(h, MAX_HEIGHT), b: b.filter((c) => c[1] + c[3] <= MAX_HEIGHT) };
}

/** How far `top` is below the title of its page; undefined without a title beside it. */
function belowTitle(parent: Element, top: number): number | undefined {
  const head = [...parent.children].find((c) => c.matches('.page-head'));
  return head && Math.max(0, Math.round(top - head.getBoundingClientRect().top));
}

/** How much further down than `el` the cards of this shape will be: the title is not complete yet. */
export function lower(el: Element, shape: Shape): number {
  const now = el.parentElement ? belowTitle(el.parentElement, el.getBoundingClientRect().top) : undefined;
  return shape.t === undefined || now === undefined ? 0 : Math.max(0, shape.t - now);
}

/** A message that it did not work is not what this place looks like. */
const isFailure = (content: readonly Element[]) =>
  content.length === 1 &&
  Boolean(content[0]?.querySelector('[role=alert], .u-c-crit-text')) &&
  Boolean(content[0]?.querySelector('button'));

/** When to measure after it has loaded: at once for a short visit, and again when parts that load by themselves are there. */
const MEASURE_AT = [400, 2500];

/** Watches the place of a "Loading…" and remembers the size of what takes it. Returns what to call when it is gone. */
export function learnShape(el: HTMLElement, place: string): () => void {
  const parent = el.parentElement;
  if (!parent) return () => {};
  const page = placeNow();
  const before = new WeakSet<Node>(parent.children);
  const seen = new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) before.add(n);
  });
  seen.observe(parent, { childList: true });
  const box = el.getBoundingClientRect();
  const from = box.left - parent.getBoundingClientRect().left;
  const less = parent.clientWidth - box.width;
  return () => {
    seen.disconnect(); // what came together with the end of loading is not in `before`
    for (const ms of MEASURE_AT)
      setTimeout(() => {
        const content = [...parent.children].filter((c) => !before.has(c) && !c.matches('.page-head'));
        // Left while it loaded: what is there now belongs to another place.
        if (!parent.isConnected || placeNow() !== page || isFailure(content)) return;
        const shape = measure(content, {
          left: parent.getBoundingClientRect().left + from,
          width: parent.clientWidth - less
        });
        if (!shape) return;
        const tops = content.map((c) => c.getBoundingClientRect()).filter((r) => r.height > 0);
        const t = tops.length ? belowTitle(parent, Math.min(...tops.map((r) => r.top))) : undefined;
        rememberShape(place, t === undefined ? shape : { ...shape, t });
      }, ms);
  };
}
