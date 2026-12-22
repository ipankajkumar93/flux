// stores.ts start-up on a hub tab (#hub-wifi/guest): the route and tab both come from the first hash,
// and the first navigation away compares against that full "id/tab" hash. Own process: module load.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';

const fakeLocation = { hash: '#hub-wifi/guest' };
Object.assign(globalThis, {
  window: { addEventListener: () => {}, matchMedia: () => ({ matches: false }) },
  location: fakeLocation,
  document: { documentElement: { setAttribute: () => {} } },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }
});

const stores = await import('../src/lib/stores');

test('the first hash can name a hub tab', () => {
  assert.equal(get(stores.route), 'hub-wifi');
  assert.equal(get(stores.routeTab), 'guest');
  stores.go('hub-wifi', 'guest'); // already there: nothing changes
  assert.equal(fakeLocation.hash, '#hub-wifi/guest');
  stores.go('devices');
  assert.equal(fakeLocation.hash, 'devices');
  assert.equal(get(stores.routeTab), '');
});
