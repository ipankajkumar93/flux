// U-TD7b: snapshots helper ACL split + WebCrypto AES-GCM encrypt/decrypt round-trip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decryptSnapshot, encryptSnapshot, parseSnapshotSchedule, updateSnapshotCron } from '../src/lib/snapshots';
import { createMockRouter } from './helpers/mockRouter';

test('WebCrypto snapshot encryption round-trips and rejects wrong passphrase', async () => {
  const sample = JSON.stringify({ schema: 1, files: { '/etc/config/flux': "option mode 'gateway'" } });
  const env = await encryptSnapshot(sample, 'correct-horse-battery');
  assert.equal(env.format, 'flux-snapshot-enc-v1');
  assert.ok(!env.ct.includes('gateway'));
  const plain = await decryptSnapshot(env, 'correct-horse-battery');
  assert.equal(plain, sample);
  await assert.rejects(() => decryptSnapshot(env, 'wrong-password'));
});

test('flux.snapshot ACL denies get/preview/write for flux-readonly', () => {
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8'));
  // U-SNAP-MORE: USB and peer copies hold secrets too: admin only, never the read-only role.
  assert.deepEqual(acl.flux.read.ubus['flux.snapshot'], [
    'list',
    'get',
    'preview',
    'usb_targets',
    'get_usb',
    'list_peer',
    'get_peer'
  ]);
  assert.deepEqual(acl.flux.write.ubus['flux.snapshot'], ['create', 'delete', 'copy_usb', 'put_peer', 'delete_peer']);
  assert.deepEqual(acl['flux-readonly'].read.ubus['flux.snapshot'], ['list']);
  assert.equal(acl['flux-readonly'].write?.ubus?.['flux.snapshot'], undefined);
  assert.deepEqual(acl.flux.read.file['/etc/flux/heal-report.json'], ['read']);
});

test('snapshot schedule cron delta preserves non-Flux entries and parses schedule', () => {
  const base = '0 5 * * * /usr/bin/custom\n';
  const daily = updateSnapshotCron(base, 'daily');
  assert.equal(parseSnapshotSchedule(daily), 'daily');
  assert.match(daily, /\/usr\/bin\/custom/);
  const weekly = updateSnapshotCron(daily, 'weekly');
  assert.equal(parseSnapshotSchedule(weekly), 'weekly');
  assert.equal((weekly.match(/# flux-snapshot/g) ?? []).length, 1);
  const monthly = updateSnapshotCron(weekly, 'monthly');
  assert.equal(parseSnapshotSchedule(monthly), 'monthly');
  const off = updateSnapshotCron(monthly, 'off');
  assert.equal(parseSnapshotSchedule(off), 'off');
  assert.equal(off, base);
});

const snapRouter = (opts: {
  same?: boolean;
  files?: Record<string, string>;
  changed?: string[];
  uci?: Record<string, Record<string, unknown>>;
}) =>
  createMockRouter({
    uci: (opts.uci ?? { system: { cfg01: { '.type': 'system', hostname: 'now' } } }) as never,
    handlers: {
      'flux.snapshot.preview': () => ({
        ok: true,
        changed: opts.changed ?? Object.keys(opts.files ?? {}),
        same_device: opts.same ?? true,
        from_model: 'Other Box',
        from_release: '25.12.5',
        model: 'This Box'
      }),
      'flux.snapshot.get': (p) => ({
        ok: true,
        snapshot: { schema: 1, id: p.id, ts: 1, label: 'x', reason: 'manual', hash: 'h', files: opts.files ?? {} }
      }),
      'flux.snapshot.list': () => ({ ok: false, error: 'locked' }),
      'flux.snapshot.delete': () => ({ ok: false, error: 'not_found' })
    }
  });

test('snapshot replies are strict: a refusal is an error, never an empty list or a silent "deleted"', async () => {
  const { listSnapshots, deleteSnapshot, previewSnapshot } = await import('../src/lib/snapshots');
  const router = snapRouter({});
  try {
    await assert.rejects(() => listSnapshots(), /refused the snapshot request \(locked\)/);
    await assert.rejects(() => deleteSnapshot('1797700000-1'), /not_found/);
    await assert.rejects(() => previewSnapshot('../../etc/shadow'), /Unknown snapshot/);
    assert.ok(!router.calls.some((c) => c.method === 'preview'), 'a bad id never reaches the router');
  } finally {
    router.restore();
  }
});

test('restore from another model needs an explicit OK; restore plans every config before staging any', async () => {
  const { stageSnapshotRestore } = await import('../src/lib/snapshots');
  let router = snapRouter({
    same: false,
    files: { '/etc/config/system': "config system 'cfg01'\n\toption hostname 'old'\n" }
  });
  try {
    await assert.rejects(() => stageSnapshotRestore('1797700000-1'), /taken on a Other Box/);
    assert.equal(router.uci.system?.cfg01?.hostname, 'now');
    const r = await stageSnapshotRestore('1797700000-1', { allowOtherDevice: true });
    assert.equal(r.stagedCount > 0, true);
  } finally {
    router.restore();
  }
  // second file cannot be parsed: the first one must not be staged either
  router = snapRouter({
    files: {
      '/etc/config/system': "config system 'cfg01'\n\toption hostname 'old'\n",
      '/etc/config/zzz': 'this is not uci {{{\n'
    },
    uci: { system: { cfg01: { '.type': 'system', hostname: 'now' } }, zzz: {} }
  });
  try {
    await assert.rejects(() => stageSnapshotRestore('1797700000-1'));
    assert.ok(
      !router.calls.some(
        (c) => c.object === 'uci' && (c.method === 'set' || c.method === 'add' || c.method === 'delete')
      )
    );
  } finally {
    router.restore();
  }
  router = snapRouter({ changed: ['/etc/config/system'], files: {} });
  try {
    await assert.rejects(() => stageSnapshotRestore('1797700000-1'), /no copy of \/etc\/config\/system/);
  } finally {
    router.restore();
  }
});

test('snapshot UI: own components, load/error states, passphrase confirm, plain-download warning, device warning', () => {
  const panel = readFileSync('src/components/firmware/SnapshotsPanel.svelte', 'utf8');
  const download = readFileSync('src/components/firmware/SnapshotDownload.svelte', 'utf8');
  const restore = readFileSync('src/components/firmware/SnapshotRestore.svelte', 'utf8');
  const fw = readFileSync('src/screens/Firmware.svelte', 'utf8');
  assert.match(fw, /<SnapshotsPanel \/>/);
  assert.doesNotMatch(fw, /listSnapshots|deleteSnapshot/);
  assert.match(panel, /\{#if loading\}/);
  assert.match(panel, /\{:else if loadError\}/);
  assert.doesNotMatch(panel, /triggerJsonDownload/, 'every download goes through the dialog');
  assert.match(download, /ready = \$derived\(plain \|\| \(pass !== '' && pass2 === pass\)\)/, 'passphrase twice, or an explicit choice');
  assert.match(download, /if \(!id \|\| !ready\) return;/);
  assert.match(download, /confirmDisabled=\{!ready\}/);
  assert.match(restore, /allowOtherDevice: otherDeviceOk/);
  assert.match(restore, /!preview\.sameDevice && !otherDeviceOk/);
  assert.match(restore, /firmware\.snapStagedFirst/);
});

test('HW-174: flux.snapshot checks free storage with headroom and snapCall reports free space on no_space', async () => {
  const { createSnapshot } = await import('../src/lib/snapshots');
  const r = createMockRouter({
    handlers: {
      'flux.snapshot.create': () => ({ ok: false, error: 'no_space', free_kb: 120 })
    }
  });
  try {
    await assert.rejects(() => createSnapshot('Test', 'manual'), /Not enough free storage.*120 KB free/);
  } finally {
    r.restore();
  }
  const r2 = createMockRouter({
    handlers: {
      'flux.snapshot.create': () => ({ ok: false, error: 'no_space', free_kb: 0 })
    }
  });
  try {
    await assert.rejects(() => createSnapshot('Test', 'manual'), /Not enough free storage.*0 KB free/);
  } finally {
    r2.restore();
  }
  const helper = readFileSync('openwrt/files/usr/libexec/rpcd/flux.snapshot', 'utf8');
  assert.match(helper, /df -Pk/);
  assert.match(helper, /error:\s*'no_space',\s*free_kb:/);
});

test('HW-183: flux.snapshot locks in /tmp on routers and checks freeKb before lock() on create', () => {
  const helper = readFileSync('openwrt/files/usr/libexec/rpcd/flux.snapshot', 'utf8');
  assert.match(helper, /let LOCK = .*\/tmp\/flux-snapshot\.lock/);
  const createBlock = helper.slice(helper.indexOf("if (method == 'create')"));
  const freeIdx = createBlock.indexOf('freeKb()');
  const lockIdx = createBlock.indexOf('if (!lock())');
  assert.ok(freeIdx > 0 && lockIdx > freeIdx, `expected freeKb() (${freeIdx}) before if (!lock()) (${lockIdx})`);
});
