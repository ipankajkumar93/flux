// Lazy screen modules: a synchronous cache (so revisiting a screen renders instantly instead of
// flashing a skeleton through an {#await}) plus intent-based prefetch (nav hover/focus/touch).
import { tr } from './i18n';
import { HUBS } from './nav';
import type { Component } from 'svelte';

/** Screens render without props. */
export type ScreenComponent = Component;
export type ScreenLoader = () => Promise<{ default: ScreenComponent }>;

const loaded = new Map<string, ScreenComponent>();
const inflight = new Map<string, Promise<ScreenComponent>>();
let registry: Record<string, ScreenLoader> = {};

export function registerScreens(loaders: Record<string, ScreenLoader>): void {
  registry = { ...registry, ...loaders };
}

export function cachedScreen(id: string): ScreenComponent | null {
  return loaded.get(id) ?? null;
}

export function loadScreen(id: string, loader: ScreenLoader | undefined = registry[id]): Promise<ScreenComponent> {
  const hit = loaded.get(id);
  if (hit) return Promise.resolve(hit);
  const pending = inflight.get(id);
  if (pending) return pending;
  if (!loader) return Promise.reject(new Error(tr('screenCache.unknownScreen', 'Unknown screen: {id}', { id })));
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

/**
 * A screen module that failed to load. Browsers cache a failed dynamic import, so retrying the
 * same file can never succeed; the usual cause is that Flux was updated on the router while this
 * tab was open, and the old build's files are gone. Only a page reload fixes that.
 */
export function isModuleLoadError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? '');
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Failed to fetch|Unable to preload CSS/i.test(msg);
}

/** Whether the router is serving Flux right now (fresh request, never from cache). */
export async function routerServesFlux(timeoutMs = 5000): Promise<boolean> {
  if (typeof fetch === 'undefined') return false;
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const t = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const r = await fetch(`./index.html?probe=${Date.now()}`, { cache: 'no-store', signal: ctl?.signal ?? null });
    return r.ok;
  } catch {
    return false;
  } finally {
    if (t) clearTimeout(t);
  }
}

/** Test hook. */
export function _resetScreenCache(): void {
  loaded.clear();
  inflight.clear();
  registry = {};
}
