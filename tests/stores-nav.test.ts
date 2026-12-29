// Phase 6: stores.ts navigation and preferences in a browser-like environment. The hashchange handler
// (browser back/forward) registers at module load only when `window` exists, so the shims are set up
// before the module is imported. Each test file runs in its own process, so this cannot leak.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';

type Listener = () => void;
const listeners: Record<string, Listener[]> = {};
const storage = new Map<string, string>();
const fakeLocation = { hash: '#devices' };
const attrs: Record<string, string> = {};
let prefersDark = true;

Object.assign(globalThis, {
  window: {
    addEventListener: (ev: string, fn: Listener) => (listeners[ev] ??= []).push(fn),
    matchMedia: () => ({ matches: prefersDark })
  },
  location: fakeLocation,
  document: { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } },
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k)
  }
});

const stores = await import('../src/lib/stores');
const unsaved = await import('../src/lib/unsaved');

/** The browser changes location.hash, then fires hashchange. */
function browserNavigates(hash: string) {
  fakeLocation.hash = hash;
  for (const fn of listeners.hashchange ?? []) fn();
}

test('first load: no saved theme follows the system dark preference and is written to the page', () => {
  assert.equal(get(stores.theme), 'dark');
  assert.equal(attrs['data-theme'], 'dark');
  assert.equal(storage.get('flux-theme'), 'dark');
  stores.toggleTheme();
  assert.equal(get(stores.theme), 'light');
  assert.equal(attrs['data-theme'], 'light');
  assert.equal(storage.get('flux-theme'), 'light');
  prefersDark = false;
});

test('the route comes from the initial hash', () => {
  assert.equal(get(stores.route), 'devices');
});

test('browser back/forward with nothing unsaved changes the page', () => {
  browserNavigates('#beacons');
  assert.equal(get(stores.route), 'beacons');
  browserNavigates('#beacons'); // same hash again: nothing happens
  assert.equal(get(stores.route), 'beacons');
});

test('browser back/forward with unsaved changes keeps the page and asks first', () => {
  let dirty = true;
  const off = unsaved.registerUnsavedGuard({
    label: 'Wi-Fi',
    isDirty: () => dirty,
    save: () => true,
    discard: () => (dirty = false)
  });
  try {
    browserNavigates('#devices');
    assert.equal(get(stores.route), 'beacons', 'still on the page with unsaved edits');
    assert.equal(fakeLocation.hash, 'beacons', 'the address bar is put back');
    assert.deepEqual(get(unsaved.unsavedPrompt), { open: true, labels: ['Wi-Fi'], busy: false });

    // Putting the hash back fires hashchange once more: that echo must not navigate or prompt again.
    browserNavigates('#beacons');
    assert.equal(get(stores.route), 'beacons');

    unsaved.discardAndProceed();
    assert.equal(get(stores.route), 'devices', 'after Discard the navigation goes through');
    assert.equal(get(unsaved.unsavedPrompt).open, false);
  } finally {
    off();
  }
});

test('browser back/forward with unsaved changes, then Cancel, stays put', () => {
  const off = unsaved.registerUnsavedGuard({ isDirty: () => true, save: () => true, discard: () => {} });
  try {
    browserNavigates('#map');
    assert.equal(get(stores.route), 'devices');
    unsaved.cancelUnsavedPrompt();
    assert.equal(get(stores.route), 'devices');
  } finally {
    off();
  }
});

test('go(): same page is a no-op; another page updates route, tab and hash', () => {
  stores.go('devices');
  assert.equal(get(stores.route), 'devices');
  stores.go('system-admin', 'software');
  assert.equal(get(stores.routeTab), 'software');
  assert.match(fakeLocation.hash, /software/);
});

test('goSub(): inner tabs go into the address; the page asks only when its guard covers tabs', () => {
  stores.go('local-network');
  stores.goSub(['active-leases']);
  assert.equal(fakeLocation.hash.replace(/^#/, ''), 'local-network/active-leases');
  assert.deepEqual(get(stores.subPath), ['active-leases']);
  stores.go('local-network');
  assert.deepEqual(get(stores.subPath), ['active-leases'], 'the page is already open: its tab stays');
  browserNavigates('#local-network');
  assert.deepEqual(get(stores.subPath), [], 'Back to the first tab');

  let dirty = true;
  const guard = { isDirty: () => dirty, save: () => true, discard: () => (dirty = false) };
  let off = unsaved.registerUnsavedGuard(guard);
  stores.goSub(['dns-local-names']);
  assert.deepEqual(get(stores.subPath), ['dns-local-names'], 'edits that survive a tab switch do not ask');
  off();
  off = unsaved.registerUnsavedGuard({ ...guard, tabs: true });
  try {
    browserNavigates('#local-network');
    assert.deepEqual(get(stores.subPath), ['dns-local-names'], 'Back keeps the tab with edits');
    assert.equal(get(unsaved.unsavedPrompt).open, true);
    unsaved.discardAndProceed();
    assert.deepEqual(get(stores.subPath), []);
  } finally {
    off();
  }
});

test('goSub(): names from the router are encoded, a hub without a tab gets its first one', () => {
  stores.go('wi-fi-mesh');
  stores.goSub(['a/b;c']);
  assert.equal(fakeLocation.hash.replace(/^#/, ''), 'wi-fi-mesh/main-wi-fi/a%2Fb%3Bc');
  browserNavigates('#local-network/%E0%A4%A');
  assert.deepEqual(get(stores.subPath), [], 'a broken address opens the first tab');
  browserNavigates('#wi-fi-mesh/main-wi-fi/a%2Fb%3Bc');
  assert.deepEqual(get(stores.subPath), ['a/b;c']);
});

test('steps for Back: a correction and a search jump replace the address, a click adds a step', () => {
  const replaced: string[] = [];
  Object.assign(globalThis, {
    history: {
      state: null,
      replaceState: (_s: unknown, _t: string, url: string) => {
        replaced.push(url);
        fakeLocation.hash = url;
      }
    }
  });
  try {
    stores.go('devices');
    stores.go('local-network');
    stores.goSub(['interfaces']);
    stores.goSub(['interfaces']);
    assert.deepEqual(replaced, []);
    stores.goSub(['ports-routes'], { replace: true });
    stores.asOneStep(() => stores.goSub(['dns-local-names']));
    assert.deepEqual(replaced, ['#local-network/ports-routes', '#local-network/dns-local-names']);
    stores.goSub(['interfaces']);
    assert.equal(replaced.length, 2, 'only the jump itself is merged');
    browserNavigates('#guest-wi-fi');
    assert.equal(replaced.at(-1), '#wi-fi-mesh/guest-wi-fi', 'a tab without its menu is written out');
    browserNavigates('');
    assert.equal(replaced.at(-1), '#overview');
    assert.equal(get(stores.route), 'overview');
  } finally {
    Reflect.deleteProperty(globalThis, 'history');
  }
});

test('bumpDeviceConfig ticks the shared refresh counter', () => {
  const before = get(stores.deviceConfigTick);
  stores.bumpDeviceConfig();
  assert.equal(get(stores.deviceConfigTick), before + 1);
});

test('openManage() opens Beacons and hands over the router to manage', () => {
  stores.go('devices');
  stores.openManage('192.168.1.2');
  assert.equal(get(stores.route), 'beacons');
  assert.equal(get(stores.pendingManageBeaconIp), '192.168.1.2');
});
