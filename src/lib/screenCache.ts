// Lazy screen modules: a synchronous cache (so revisiting a screen renders instantly instead of
// flashing a skeleton through an {#await}) plus intent-based prefetch (nav hover/focus/touch).
import { HUBS } from './nav';

export type ScreenLoader = () => Promise<{ default: any }>;

const loaded = new Map<string, any>();
const inflight = new Map<string, Promise<any>>();
let registry: Record<string, ScreenLoader> = {};

export function registerScreens(loaders: Record<string, ScreenLoader>): void {
  registry = { ...registry, ...loaders };
}

export function cachedScreen(id: string): any | null {
  return loaded.get(id) ?? null;
}

export function loadScreen(id: string, loader: ScreenLoader | undefined = registry[id]): Promise<any> {
  const hit = loaded.get(id);
  if (hit) return Promise.resolve(hit);
  const pending = inflight.get(id);
  if (pending) return pending;
  if (!loader) return Promise.reject(new Error(`Unknown screen: ${id}`));
  const p = loader()
    .then((m) => {
      loaded.set(id, m.default);
      return m.default;
    })
    .finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

/** Warm a route's module (hub ids warm their first tab). Errors are ignored; the real load retries. */
export function prefetchRoute(id: string): void {
  const target = HUBS[id] ? HUBS[id].tabs[0]?.id : id;
  if (!target || loaded.has(target) || inflight.has(target) || !registry[target]) return;
  void loadScreen(target).catch(() => {});
}

/** Test hook. */
export function _resetScreenCache(): void {
  loaded.clear();
  inflight.clear();
  registry = {};
}
