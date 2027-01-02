// Software screen logic split out in U-R5h: package search, fleet update selection, ordering, sign-in
// filtering and the outcome of a fleet update batch (C-55 Gateway hold).
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Pkg } from '../src/lib/software';
import type { FleetRouterUpdateStatus } from '../src/lib/update';
import {
  filterPackages,
  fleetOutcome,
  formatCheckedAgo,
  installedSets,
  needsSignIn,
  orderTargetsBeaconsFirst,
  roleLabel,
  runnableAfterSignIn,
  selectedFrom,
  shortVersion
} from '../src/lib/softwareView';

function router(over: Partial<FleetRouterUpdateStatus> = {}): FleetRouterUpdateStatus {
  return {
    ip: '192.168.1.1',
    name: 'Gateway',
    role: 'gateway',
    authenticated: true,
    installedVersion: '0.1.0-r1',
    availableVersion: '0.2.0-r1',
    hasUpdate: true,
    feedMissing: false,
    check: null,
    checkedAt: null,
    problem: '',
    mdnsHint: false,
    ...over
  };
}
const gw = router();
const ap1 = router({ ip: '192.168.1.2', name: 'Office', role: 'adopt' });
const ap2 = router({ ip: '192.168.1.3', name: 'Garage', role: 'monitor', authenticated: false });
const done = router({ ip: '192.168.1.4', name: 'Attic', role: 'adopt', hasUpdate: false });

test('filterPackages is case-insensitive on the name; installedSets lists names and feature ids', () => {
  const pkgs: Pkg[] = [
    {
      name: 'sqm-scripts',
      version: '1',
      installed: true,
      notable: { id: 'sqm', label: 'SQM', hint: '', pkg: 'sqm-scripts' }
    },
    { name: 'luci', version: '2', installed: true }
  ];
  assert.deepEqual(
    filterPackages(pkgs, 'SQM').map((p) => p.name),
    ['sqm-scripts']
  );
  assert.equal(filterPackages(pkgs, '').length, 2);
  const s = installedSets(pkgs);
  assert.deepEqual([...s.names], ['sqm-scripts', 'luci']);
  assert.deepEqual([...s.featureIds], ['sqm']);
});

test('labels: role, short version, checked-ago text', () => {
  assert.equal(roleLabel('gateway'), 'Gateway');
  assert.equal(roleLabel('adopt'), 'Adopted AP');
  assert.equal(roleLabel('monitor'), 'Monitored AP');
  assert.equal(shortVersion('0.2.0-r1'), '0.2.0');
  assert.equal(shortVersion('0.2.0-1'), '0.2.0');
  assert.equal(shortVersion(undefined), '');
  const now = 10 * 3_600_000;
  assert.equal(formatCheckedAgo(null, now), 'Checks automatically every 12h');
  assert.equal(formatCheckedAgo(now - 10_000, now), 'Checked just now · auto-checks every 12h');
  assert.equal(formatCheckedAgo(now - 5 * 60_000, now), 'Checked 5m ago · auto-checks every 12h');
  assert.equal(formatCheckedAgo(now - 3 * 3_600_000, now), 'Checked 3h ago · auto-checks every 12h');
  assert.equal(
    formatCheckedAgo(now + 60_000, now),
    'Checked just now · auto-checks every 12h',
    'clock skew is not negative'
  );
});

test('selection: routers with an update are pre-checked; the user can untick; up-to-date ones never count', () => {
  const routers = [gw, ap1, ap2, done];
  assert.deepEqual([...selectedFrom(routers, {})], [gw.ip, ap1.ip, ap2.ip]);
  assert.deepEqual([...selectedFrom(routers, { [ap1.ip]: false })], [gw.ip, ap2.ip]);
  assert.deepEqual([...selectedFrom(routers, { [done.ip]: true })], [gw.ip, ap1.ip, ap2.ip]);
});

test('the Gateway is ordered last; sign-in is needed only for nodes not signed in', () => {
  assert.deepEqual(
    orderTargetsBeaconsFirst([gw, ap1, ap2]).map((r) => r.name),
    ['Office', 'Garage', 'Gateway']
  );
  assert.deepEqual(
    [gw, ap1, ap2].filter(needsSignIn).map((r) => r.name),
    ['Garage']
  );
  assert.deepEqual(
    runnableAfterSignIn([gw, ap1, ap2], []).map((r) => r.name),
    ['Gateway', 'Office']
  );
  assert.deepEqual(
    runnableAfterSignIn([gw, ap2], [ap2.ip]).map((r) => r.name),
    ['Gateway', 'Garage']
  );
});

test('fleetOutcome: clean node update, failure holds the Gateway (C-55), override does not hold it', () => {
  const clean = fleetOutcome({ beaconSucceeded: ['Office'], beaconFailed: [], gatewayUpdated: false }, [ap1], false);
  assert.deepEqual(clean, {
    notes: ['Office: updated cleanly'],
    heldGateway: null,
    error: '',
    successToast: 'Updated 1 beacon(s) cleanly.'
  });
  const failed = {
    beaconSucceeded: [],
    beaconFailed: [{ ip: ap1.ip, name: 'Office', error: 'timeout' }],
    gatewayUpdated: false
  };
  const held = fleetOutcome(failed, [ap1, gw], false);
  assert.equal(held.heldGateway, gw);
  assert.deepEqual(held.notes, ['Office: timeout']);
  assert.equal(held.error, '1 beacon update(s) did not complete.');
  assert.equal(held.successToast, '');
  assert.equal(fleetOutcome(failed, [ap1, gw], true).heldGateway, null);
  const gwErr = fleetOutcome(
    { beaconSucceeded: [], beaconFailed: [], gatewayUpdated: false, gatewayError: 'apk failed' },
    [gw],
    false
  );
  assert.deepEqual(gwErr.notes, ['Gateway: apk failed']);
  assert.equal(gwErr.error, 'apk failed');
  assert.equal(gwErr.heldGateway, null);
  const all = fleetOutcome({ beaconSucceeded: ['Office'], beaconFailed: [], gatewayUpdated: true }, [ap1, gw], false);
  assert.equal(all.successToast, '', 'a Gateway update reloads the page instead');
});

test('HW-175: FleetUpdateTable mobile card checkboxes have accessible labels matching desktop', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync('src/components/software/FleetUpdateTable.svelte', 'utf8');
  const matches = src.match(/aria-label=\{`Select \$\{r\.name\} for update`\}/g) ?? [];
  assert.equal(matches.length, 2, 'both desktop table and mobile card checkboxes must be labelled');
});
