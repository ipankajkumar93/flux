// U-PKG-UPDATES: add-on package updates. Sample lines are real `apk` 3 output from OpenWrt 25.12.6.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'svelte/store';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  autoCheckPkgUpdates,
  classifyPackage,
  listUpdates,
  parseSimulation,
  parseUpgradable,
  pkgUpdateState,
  planBlocker,
  recordPkgUpdates,
  releaseBehind,
  splitNameVersion,
  updatePackage,
  updatePackages,
  withoutUpdated,
  type PkgUpdate
} from '../src/lib/pkgUpdates';
import { AUTO_UPDATE_INTERVAL_MS } from '../src/lib/update';

const REAL = [
  'busybox-1.37.0-r8 x86_64 {feeds/base/utils/busybox} (GPL-2.0) [upgradable from: busybox-1.37.0-r6]',
  'libubox20260213-2026.11.02~ff13b89e-r1 x86_64 {feeds/base/libs/libubox} (ISC) [upgradable from: libubox20260213-2026.06.19~7dd12784-r1]',
  'luci-base-26.354.63118~5387366 x86_64 {feeds/luci/modules/luci-base} (Apache-2.0) [upgradable from: luci-base-26.288.56989~75a306d]',
  'px5g-mbedtls-13 x86_64 {feeds/base/utils/px5g-mbedtls} (LGPL-2.1) [upgradable from: px5g-mbedtls-12]',
  'pbr-1.2.4-r4 noarch {feeds/packages/net/pbr} (AGPL-3.0-or-later) [upgradable from: pbr-1.2.3-r1]',
  'ucode-mod-fs-2026.07.09~b885dd0f-r5 x86_64 {feeds/base/utils/ucode} (ISC) [upgradable from: ucode-mod-fs-2026.01.16~85922056-r2]',
  'uhttpd-2026.11.05~93b05e0b-r3 x86_64 {feeds/base/network/services/uhttpd} (ISC) [upgradable from: uhttpd-2026.06.01~1a2b3c4d-r1]',
  'flux-0.1.4-r1 noarch {flux} (GPL-3.0-or-later) [upgradable from: flux-0.1.0-r1]',
  'usteer-2026.12.16~e6549816-r1 x86_64 {feeds/packages/net/usteer} (GPL-2.0) [upgradable from: usteer-2026.05.01~1a2b3c4d-r1]',
  'garbage line without brackets',
  ''
].join('\n');

test('parseUpgradable reads real apk lines, keeps origins and sorts by name', () => {
  const items = parseUpgradable(REAL);
  assert.deepEqual(
    items.map((i) => [i.name, i.from, i.to, i.kind]),
    [
      ['busybox', '1.37.0-r6', '1.37.0-r8', 'firmware'],
      ['flux', '0.1.0-r1', '0.1.4-r1', 'flux'],
      ['libubox20260213', '2026.06.19~7dd12784-r1', '2026.11.02~ff13b89e-r1', 'firmware'],
      ['luci-base', '26.288.56989~75a306d', '26.354.63118~5387366', 'addon'],
      ['pbr', '1.2.3-r1', '1.2.4-r4', 'addon'],
      ['px5g-mbedtls', '12', '13', 'firmware'],
      ['ucode-mod-fs', '2026.01.16~85922056-r2', '2026.07.09~b885dd0f-r5', 'firmware'],
      ['uhttpd', '2026.06.01~1a2b3c4d-r1', '2026.11.05~93b05e0b-r3', 'firmware'],
      ['usteer', '2026.05.01~1a2b3c4d-r1', '2026.12.16~e6549816-r1', 'addon']
    ]
  );
  assert.equal(items.find((i) => i.name === 'pbr')?.origin, 'feeds/packages/net/pbr');
});

test('a line whose "from" names another package is ignored', () => {
  assert.deepEqual(
    parseUpgradable('pbr-1.2.4-r4 noarch {feeds/packages/net/pbr} (x) [upgradable from: other-1.0-r1]'),
    []
  );
});

test('splitNameVersion handles digits in names and versions without a release', () => {
  assert.deepEqual(splitNameVersion('libiwinfo20230701-2026.12.16~fddb8642-r1'), {
    name: 'libiwinfo20230701',
    version: '2026.12.16~fddb8642-r1'
  });
  assert.deepEqual(splitNameVersion('px5g-mbedtls-13'), { name: 'px5g-mbedtls', version: '13' });
  assert.equal(splitNameVersion('noversion'), null);
});

test('classifyPackage: kernel modules, core packages and unknown origins are firmware parts', () => {
  assert.equal(classifyPackage('kmod-wireguard', 'feeds/packages/x'), 'firmware');
  assert.equal(classifyPackage('dnsmasq-full', 'feeds/packages/x'), 'firmware'); // essential by name
  assert.equal(classifyPackage('rpcd-mod-file', 'feeds/luci/x'), 'firmware');
  assert.equal(classifyPackage('ddns-scripts', ''), 'firmware'); // unknown origin: assume the worst
  assert.equal(classifyPackage('ddns-scripts', 'feeds/packages/net/ddns-scripts'), 'addon');
  assert.equal(classifyPackage('flux-mesh', 'flux'), 'flux');
});

test('parseSimulation sorts upgrades, installs and removals', () => {
  const plan = parseSimulation(
    [
      '(1/4) Upgrading libuclient20201210 (2026.06.07~daad21fa-r1 -> 2026.06.07~daad21fa-r2)',
      '(2/4) Installing libfoo (1.0-r1)',
      '(3/4) Purging oldpkg (1.0-r1)',
      '( 4/4) Upgrading owut (a -> b)',
      'OK: 12.7 MiB in 144 packages'
    ].join('\n')
  );
  assert.deepEqual(plan, { upgrades: ['libuclient20201210', 'owut'], installs: ['libfoo'], removals: ['oldpkg'] });
});

test('planBlocker refuses removals and firmware parts, allows add-on-only plans', () => {
  const known = parseUpgradable(REAL);
  assert.equal(planBlocker({ upgrades: ['pbr'], installs: [], removals: [] }, known), '');
  assert.match(planBlocker({ upgrades: ['pbr'], installs: [], removals: ['x'] }, known), /remove x/);
  assert.match(
    planBlocker({ upgrades: ['libubox20260213', 'luci-base'], installs: [], removals: [] }, known),
    /libubox20260213/
  );
  assert.match(planBlocker({ upgrades: ['kmod-foo'], installs: [], removals: [] }, known), /kmod-foo/);
  // an upgrade of something the check did not list is refused; a new add-on dependency is fine
  assert.match(planBlocker({ upgrades: ['pbr', 'libunknown1'], installs: [], removals: [] }, known), /libunknown1/);
  assert.equal(planBlocker({ upgrades: ['pbr'], installs: ['libfoo'], removals: [] }, known), '');
  assert.match(planBlocker({ upgrades: ['pbr'], installs: ['kmod-foo'], removals: [] }, known), /kmod-foo/);
});

test('releaseBehind compares x.y.z only', () => {
  assert.equal(releaseBehind('25.12.6', '25.12.7'), true);
  assert.equal(releaseBehind('25.12.7', '25.12.7'), false);
  assert.equal(releaseBehind('25.12.10', '25.12.7'), false);
  assert.equal(releaseBehind('SNAPSHOT', '25.12.7'), false);
});

/** A router where `apk` behaves like 25.12: pbr and luci-base are newer in the feed. */
function apkRouter(opts: { applyWorks?: boolean; lostReply?: boolean; simulate?: string } = {}) {
  const installed: Record<string, string> = { pbr: '1.2.3-r1', 'luci-base': '26.288.56989~75a306d' };
  const calls: string[][] = [];
  const router = createMockRouter({
    handlers: {
      'file.exec': (p) => {
        const args = (p.params as string[]).map(String);
        calls.push(args);
        if (p.command !== '/usr/bin/apk') return ubusError(6);
        if (args[0] === 'update') return { code: 0, stdout: 'OK' };
        if (args.join(' ') === 'list --upgradable')
          return { code: 0, stdout: installed.pbr === '1.2.3-r1' ? REAL : '' };
        if (args.join(' ') === 'list --installed') {
          return {
            code: 0,
            stdout: Object.entries(installed)
              .map(([n, v]) => `${n}-${v} noarch {feeds/x} (x) [installed]`)
              .join('\n')
          };
        }
        if (args[1] === '--simulate')
          return { code: 0, stdout: opts.simulate ?? `(1/1) Upgrading ${args[3]} (a -> b)\nOK` };
        if (args[1] === '--upgrade') {
          if (opts.applyWorks !== false) installed[args[2]!] = args[2] === 'pbr' ? '1.2.4-r4' : '26.354.63118~5387366';
          return opts.lostReply ? ubusError(7) : { code: 0, stdout: 'OK' };
        }
        return { code: 1, stderr: 'unexpected' };
      }
    }
  });
  return { router, calls, installed };
}

test('listUpdates refreshes the feed first, then lists', async () => {
  const { router, calls } = apkRouter();
  try {
    const l = await listUpdates();
    assert.deepEqual(calls.slice(0, 2), [['update'], ['list', '--upgradable']]);
    assert.equal(l.problem, '');
    assert.ok(l.items.some((i) => i.name === 'pbr'));
  } finally {
    router.restore();
  }
});

test('listUpdates still lists (with a warning) when the feed cannot be reached', async () => {
  const router = createMockRouter({
    handlers: {
      'file.exec': (p) =>
        (p.params as string[])[0] === 'update' ? { code: 4, stderr: 'wget: error 4' } : { code: 0, stdout: REAL }
    }
  });
  try {
    const l = await listUpdates();
    assert.match(l.problem, /package server/);
    assert.ok(l.items.length > 0);
  } finally {
    router.restore();
  }
});

test('listUpdates throws when the list itself is refused', async () => {
  const router = createMockRouter({
    handlers: {
      'file.exec': (p) => ((p.params as string[])[0] === 'update' ? { code: 0 } : { code: 1, stderr: 'denied' })
    }
  });
  try {
    await assert.rejects(listUpdates(), /denied/);
  } finally {
    router.restore();
  }
});

test('updatePackage dry-runs, updates, and confirms by reading the version back', async () => {
  const { router, calls } = apkRouter();
  try {
    const known = parseUpgradable(REAL);
    const r = await updatePackage(
      known.find((i) => i.name === 'pbr')!,
      known
    );
    assert.deepEqual(r, { name: 'pbr', ok: true, version: '1.2.4-r4', message: '' });
    assert.deepEqual(calls, [
      ['add', '--simulate', '--upgrade', 'pbr'],
      ['add', '--upgrade', 'pbr'],
      ['list', '--installed']
    ]);
  } finally {
    router.restore();
  }
});

test('updatePackage succeeds when the reply is lost but the version changed', async () => {
  const { router } = apkRouter({ lostReply: true });
  try {
    const known = parseUpgradable(REAL);
    assert.equal(
      (
        await updatePackage(
          known.find((i) => i.name === 'pbr')!,
          known
        )
      ).ok,
      true
    );
  } finally {
    router.restore();
  }
});

test('updatePackage reports failure when the version did not change', async () => {
  const { router } = apkRouter({ applyWorks: false });
  try {
    const known = parseUpgradable(REAL);
    const r = await updatePackage(
      known.find((i) => i.name === 'pbr')!,
      known
    );
    assert.equal(r.ok, false);
    assert.equal(r.version, '1.2.3-r1');
    assert.match(r.message, /still 1\.2\.3-r1/);
  } finally {
    router.restore();
  }
});

test('updatePackage stops before updating when the dry run touches firmware parts', async () => {
  const { router, calls, installed } = apkRouter({
    simulate: '(1/2) Upgrading libubox20260213 (a -> b)\n(2/2) Upgrading luci-base (a -> b)\nOK'
  });
  try {
    const known = parseUpgradable(REAL);
    const r = await updatePackage(
      known.find((i) => i.name === 'luci-base')!,
      known
    );
    assert.equal(r.ok, false);
    assert.match(r.message, /libubox20260213/);
    assert.equal(calls.length, 1, 'only the dry run ran');
    assert.equal(installed['luci-base'], '26.288.56989~75a306d');
  } finally {
    router.restore();
  }
});

test('updatePackage never runs apk for firmware parts, Flux packages or bad names', async () => {
  const { router, calls } = apkRouter();
  try {
    const known = parseUpgradable(REAL);
    for (const name of ['busybox', 'uhttpd', 'flux']) {
      assert.equal(
        (
          await updatePackage(
            known.find((i) => i.name === name)!,
            known
          )
        ).ok,
        false,
        name
      );
    }
    const evil: PkgUpdate = {
      name: '--allow-untrusted',
      from: '1',
      to: '2',
      origin: 'feeds/packages/x',
      kind: 'addon'
    };
    assert.equal((await updatePackage(evil, known)).ok, false);
    const spoofed: PkgUpdate = { name: 'kmod-x', from: '1', to: '2', origin: 'feeds/packages/x', kind: 'addon' };
    assert.equal((await updatePackage(spoofed, known)).ok, false);
    assert.deepEqual(calls, []);
  } finally {
    router.restore();
  }
});

test('the badge counts add-on updates and the auto check runs at most once per interval', async () => {
  const { router, calls } = apkRouter();
  try {
    recordPkgUpdates([], Date.now() - AUTO_UPDATE_INTERVAL_MS - 1);
    await autoCheckPkgUpdates();
    assert.equal(get(pkgUpdateState).addons, 3); // luci-base, pbr, usteer
    assert.equal(get(pkgUpdateState).firmware, 5);
    const n = calls.length;
    await autoCheckPkgUpdates();
    assert.equal(calls.length, n, 'a fresh result is not checked again');
  } finally {
    router.restore();
  }
});

test('the ACL sends the update and dry run of add-ons through the checking helper only', () => {
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8'));
  const exec = acl.flux.write.file as Record<string, string[]>;
  assert.deepEqual(exec['/usr/libexec/flux/run *'], ['exec']);
  const direct = Object.keys(exec).filter((k) => k.startsWith('/usr/bin/apk add'));
  assert.deepEqual(direct, ['flux', 'flux-full', 'flux-mesh'].map((n) => `/usr/bin/apk add --upgrade ${n}`));
  const ro = JSON.stringify(acl['flux-readonly'] ?? {});
  assert.ok(!ro.includes('--upgrade'), 'the read-only role cannot update');
});

test('updatePackages runs one at a time, reports each, and the list drops only what succeeded', async () => {
  const { router, calls } = apkRouter();
  try {
    const known = parseUpgradable(REAL);
    const seen: string[] = [];
    const picks = known.filter((i) => i.name === 'pbr' || i.name === 'busybox');
    const done = await updatePackages(picks, known, undefined, (o) => seen.push(`${o.name}:${o.ok}`));
    assert.deepEqual(seen, ['busybox:false', 'pbr:true']);
    assert.ok(!calls.some((c) => c.includes('busybox')), 'the firmware part never reached apk');
    const left = withoutUpdated(known, done).map((i) => i.name);
    assert.ok(!left.includes('pbr'));
    assert.ok(left.includes('busybox'));
  } finally {
    router.restore();
  }
});

test('updatePackages turns a thrown error into a failed outcome and keeps going', async () => {
  const router = createMockRouter({
    handlers: {
      'file.exec': (p) => {
        const a = (p.params as string[]).map(String);
        if (a[3] === 'pbr') throw new Error('boom');
        if (a[1] === '--simulate') return { code: 0, stdout: 'OK' };
        if (a[1] === '--upgrade') return { code: 0 };
        return { code: 0, stdout: 'usteer-2026.12.16~e6549816-r1 x86_64 {feeds/x} (x) [installed]' };
      }
    }
  });
  try {
    const known = parseUpgradable(REAL);
    const done = await updatePackages(
      known.filter((i) => i.name === 'pbr' || i.name === 'usteer'),
      known
    );
    assert.deepEqual(
      done.map((o) => [o.name, o.ok]),
      [
        ['pbr', false],
        ['usteer', true]
      ]
    );
  } finally {
    router.restore();
  }
});
