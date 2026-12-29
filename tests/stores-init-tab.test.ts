// stores.ts start-up on a hub tab (#wi-fi-mesh/guest-wi-fi): the route and tab both come from the first hash,
// and the first navigation away compares against that full "id/tab" hash. Own process: module load.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';

const fakeLocation = { hash: '#wi-fi-mesh/guest-wi-fi' };
Object.assign(globalThis, {
  window: { addEventListener: () => {}, matchMedia: () => ({ matches: false }) },
  location: fakeLocation,
  document: { documentElement: { setAttribute: () => {} } },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }
});

const stores = await import('../src/lib/stores');

test('the first hash can name a hub tab', () => {
  assert.equal(get(stores.route), 'wi-fi-mesh');
  assert.equal(get(stores.routeTab), 'guest-wi-fi');
  stores.go('wi-fi-mesh', 'guest-wi-fi'); // already there: nothing changes
  assert.equal(fakeLocation.hash, '#wi-fi-mesh/guest-wi-fi');
  stores.go('devices');
  assert.equal(fakeLocation.hash, 'devices');
  assert.equal(get(stores.routeTab), '');
});
