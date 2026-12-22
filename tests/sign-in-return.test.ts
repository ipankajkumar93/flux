import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { ensureBrowserShims } from './helpers/mockRouter';

ensureBrowserShims();
const g = globalThis as unknown as Record<string, unknown>;
g.window ??= { addEventListener: () => {}, removeEventListener: () => {} };
g.history ??= { replaceState: () => {}, pushState: () => {} };

test('signing in to a router from another page returns to that page', async () => {
  const { go, route, routeTab, openManageForSignIn, returnFromSignIn, pendingManageBeaconIp, pendingSignInReturn } =
    await import('../src/lib/stores');

  go('parental');
  const from = { route: get(route), tab: get(routeTab) }; // Parental Controls is a tab of the Security hub
  openManageForSignIn('192.168.1.2');
  assert.equal(get(route), 'beacons');
  assert.equal(get(pendingManageBeaconIp), '192.168.1.2');

  assert.equal(returnFromSignIn('192.168.1.3'), false, 'another router signing in does not navigate');
  assert.equal(get(route), 'beacons');

  assert.equal(returnFromSignIn('192.168.1.2'), true);
  assert.deepEqual({ route: get(route), tab: get(routeTab) }, from, 'back where "Sign in" was pressed');
  assert.equal(get(pendingSignInReturn), null);
  assert.equal(returnFromSignIn('192.168.1.2'), false, 'only once');

  // Tabs come back too (Config Health lives in a hub tab).
  go('hub-diag', 'health');
  const tab = get(routeTab);
  openManageForSignIn('192.168.1.2');
  returnFromSignIn('192.168.1.2');
  assert.equal(get(route), 'hub-diag');
  assert.equal(get(routeTab), tab);

  // Leaving Beacons another way abandons it: a later sign-in there must not bounce back.
  go('parental');
  openManageForSignIn('192.168.1.2');
  go('devices');
  assert.equal(get(pendingSignInReturn), null);
});
