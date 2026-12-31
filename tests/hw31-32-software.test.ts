import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { installPackage, refreshPackageFeed, removePackage } from '../src/lib/software';
import { signInIpsFor } from '../src/lib/softwareView';
import type { FleetRouterUpdateStatus } from '../src/lib/update';

const node = (ip: string, o: Partial<FleetRouterUpdateStatus> = {}) =>
  ({ ip, name: ip, role: 'agent', authenticated: false, hasUpdate: false, ...o }) as FleetRouterUpdateStatus;

// Regression (HW-31, HIL 2026-12-23): the fleet table's "Sign in" on an up-to-date Adopted AP passed
// an empty list (`r.hasUpdate ? [r] : []`), so the dialog closed without ever contacting the router.
test('HW-31: every router that needs it can be signed in to, even with nothing to update', () => {
  const ap = node('192.168.1.2');
  assert.deepEqual(signInIpsFor([ap, ap]), ['192.168.1.2'], 'each router once');
  assert.deepEqual(signInIpsFor([node('192.168.1.1', { role: 'gateway' })]), [], 'never the Gateway');
  assert.deepEqual(signInIpsFor([node('192.168.1.3', { authenticated: true })]), [], 'already signed in');
  const src = readFileSync('src/components/software/FleetUpdateTable.svelte', 'utf8');
  assert.match(src, /<ApSignInNote nodes=\{routers\.filter\(locked\)\}/, 'one notice for all of them');
  assert.match(src, /locked = \(r: FleetRouterUpdateStatus\) => needsSignIn\(r\) && !r\.feedMissing/, 'not tied to an update');
});

const LOCKED = { code: 99, stdout: '', stderr: 'ERROR: Unable to lock database: Resource temporarily unavailable\nERROR: Failed to open apk database: Resource temporarily unavailable' };

// Regression (HW-32, HIL 2026-12-23): Software's own background `apk update` holds the apk lock for a
// few seconds after the page opens; Install/Remove pressed then failed at once with the raw lock error.
test('HW-32: apk add/del wait for the apk lock, then run', async () => {
  for (const [fn, verb] of [[installPackage, 'add'], [removePackage, 'del']] as const) {
    let n = 0;
    const router = createMockRouter({
      execHandlers: [{ match: (c, p) => c === 'apk' && p[0] === verb, reply: () => (++n < 3 ? LOCKED : { code: 0, stdout: `${verb} curl ok`, stderr: '' }) }]
    });
    try {
      const r = await fn('apk', 'curl', undefined, { lockWaitMs: 1000, lockRetryMs: 5 });
      assert.equal(r.ok, true, verb);
      assert.equal(n, 3, `${verb}: retried while locked`);
    } finally {
      router.restore();
    }
  }
});

test('HW-32: a lock that never frees ends with a plain message; other failures are not retried', async () => {
  let n = 0;
  const router = createMockRouter({ execHandlers: [{ match: (c) => c === 'apk', reply: () => (n++, LOCKED) }] });
  try {
    const r = await installPackage('apk', 'curl', undefined, { lockWaitMs: 40, lockRetryMs: 10 });
    assert.equal(r.ok, false);
    assert.match(r.log, /still busy with another package task/);
    assert.ok(n >= 2 && n <= 6, `bounded retries (${n})`);
  } finally {
    router.restore();
  }
  let m = 0;
  const r2 = createMockRouter({ execHandlers: [{ match: (c) => c === 'apk', reply: () => (m++, { code: 1, stdout: '', stderr: 'ERROR: unable to select packages:\n  nosuch (no such package)' }) }] });
  try {
    const r = await installPackage('apk', 'nosuch', undefined, { lockWaitMs: 1000, lockRetryMs: 5 });
    assert.equal(r.ok, false);
    assert.equal(m, 1, 'no retry for a real failure');
    assert.match(r.log, /no such package/);
  } finally {
    r2.restore();
  }
});

/** One apk answer for every call; `code` 7 as a ubus error means the router gave no answer in time. */
async function withApk<T>(reply: unknown, use: () => Promise<T>): Promise<T> {
  const router = createMockRouter({ execHandlers: [{ match: (c) => c === 'apk', reply: () => reply }] });
  try {
    return await use();
  } finally {
    router.restore();
  }
}
const quick = { polls: 1, pollMs: 1 };

// Regression (HW-82, HIL 2026-12-29): one feed was broken, apk only warned and ended with 0, Flux said "refreshed".
test('HW-82: a feed that apk only warns about is named, and the refresh is no success', async () => {
  const good = '[https://downloads.openwrt.org/a/packages.adb]\nOK: 11142 distinct packages available';
  assert.deepEqual(await withApk({ code: 0, stdout: good, stderr: '' }, () => refreshPackageFeed()), { ok: true, log: good });
  const bad = 'WARNING: opening /tmp/hilrepo/packages.adb: file format is invalid or inconsistent';
  const r = await withApk({ code: 0, stdout: good, stderr: bad }, () => refreshPackageFeed());
  assert.equal(r.ok, false);
  assert.match(r.log, /^Not refreshed: \/tmp\/hilrepo\/packages\.adb\. The other/);
  assert.match(r.log, /damaged/);
  assert.ok(r.log.includes(bad), "apk's own words stay");
  const sig = 'WARNING: updating and opening https://x.example/packages.adb: UNTRUSTED signature';
  assert.match((await withApk({ code: 0, stdout: good, stderr: sig }, () => refreshPackageFeed())).log, /signature .* is not trusted/);
});

// Regression (HW-83, HIL 2026-12-29): with the feed out of reach the page said "Install failed" and "TIMEOUT".
test('HW-83: why an install, removal or refresh failed, in plain words', async () => {
  for (const run of [
    () => installPackage('apk', 'tree', undefined, quick),
    () => removePackage('apk', 'absent', undefined, quick),
    () => refreshPackageFeed()
  ]) {
    const r = await withApk(ubusError(7), run);
    assert.equal(r.ok, false);
    assert.match(r.log, /did not finish this in time/);
    assert.doesNotMatch(r.log, /TIMEOUT/);
  }
  const refused = { code: 1, stdout: '', stderr: 'ERROR: wget: exited with error 5\nERROR: tree-2.3.1-r1: unexpected end of file' };
  const r = await withApk(refused, () => installPackage('apk', 'tree', undefined, quick));
  assert.match(r.log, /^The package server could not be reached/);
  assert.match(r.log, /tree-2\.3\.1-r1: unexpected end of file/);
});

// HW-138: apk ends with success and keeps a package that others need; the page said "Removed".
test('HW-138: a package that others need is not reported as removed', async () => {
  const stdout =
    'World updated, but the following packages are not removed due to:\n  libcurl4: curl flux-mesh\n\nOK: 31.1 MiB in 197 packages';
  const router = createMockRouter({ execHandlers: [{ match: (c) => c === 'apk', reply: () => ({ code: 0, stdout, stderr: '' }) }] });
  try {
    const r = await removePackage('apk', 'libcurl4');
    assert.equal(r.ok, false);
    assert.match(r.log, /libcurl4 was not removed: other packages need it\.[\s\S]*curl flux-mesh/);
  } finally {
    router.restore();
  }
});
