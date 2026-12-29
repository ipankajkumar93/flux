// stores.ts start-up with a saved theme and no hash, and a browser that refuses hash writes (some
// embedded views make location.hash read-only). Module-load branches need their own process, so
// this file sets the browser up before importing stores (see stores-nav.test.ts for the rest).
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';

type Listener = () => void;
const listeners: Record<string, Listener[]> = {};
const storage = new Map<string, string>([['flux-theme', 'dark']]);
let hash = '';
let hashWritable = true;
const fakeLocation = {
  get hash() {
    return hash;
  },
  set hash(v: string) {
    if (!hashWritable) throw new Error('SecurityError: hash is read-only here');
    hash = v;
  }
};

Object.assign(globalThis, {
  window: {
    addEventListener: (ev: string, fn: Listener) => (listeners[ev] ??= []).push(fn),
    matchMedia: () => ({ matches: false })
  },
  location: fakeLocation,
  document: { documentElement: { setAttribute: () => {} } },
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k)
  }
});

const stores = await import('../src/lib/stores');
const unsaved = await import('../src/lib/unsaved');

test('a saved theme wins over the system preference; toggling from dark gives light', () => {
  assert.equal(get(stores.theme), 'dark');
  stores.toggleTheme();
  assert.equal(get(stores.theme), 'light');
  assert.equal(storage.get('flux-theme'), 'light');
});

test('an empty hash opens the Map', () => {
  assert.equal(get(stores.route), 'overview');
  assert.equal(get(stores.routeTab), '');
});

test('a browser that refuses hash writes still navigates, and back/forward is still guarded', () => {
  hashWritable = false;
  stores.go('devices');
  assert.equal(get(stores.route), 'devices', 'the page changes even though the address bar could not');

  // Back/forward with unsaved work: Flux cannot put the hash back, but still asks before leaving.
  const off = unsaved.registerUnsavedGuard({ isDirty: () => true, save: () => true, discard: () => {} });
  try {
    hash = '#beacons';
    for (const fn of listeners.hashchange ?? []) fn();
    assert.equal(get(stores.route), 'devices');
    assert.equal(get(unsaved.unsavedPrompt).open, true);
    unsaved.cancelUnsavedPrompt();
  } finally {
    off();
    hashWritable = true;
  }
});
