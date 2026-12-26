// U-SNAP-MORE: import a snapshot file, USB copies, and snapshot exchange with Adopted APs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { defaultUbusClient, type UbusClient } from '../src/lib/ubus';
import { encryptSnapshot } from '../src/lib/snapshots';
import {
  SNAPSHOT_PATHS,
  SnapshotFileError,
  checkSnapshotShape,
  copySnapshotToUsb,
  exchangeWithAdoptedAps,
  loadUsbState,
  peerKey,
  previewImported,
  readSnapshotFile,
  readUsbSnapshot,
  saveUsbAuto,
  stageImportedRestore
} from '../src/lib/snapshotCopies';
import { createMockRouter } from './helpers/mockRouter';

const SYSTEM_FILE = "config system 'sys'\n\toption hostname 'old-name'\n";
const snapshot = (over: Record<string, unknown> = {}) => ({
  schema: 1,
  id: '1797900000-0',
  ts: 1797900000,
  label: 'Manual snapshot',
  reason: 'manual',
  hash: 'abc',
  manifest: { model: 'glinet,gl-mt6000', release: '25.12.6' },
  files: { '/etc/config/system': SYSTEM_FILE, '/etc/crontabs/root': '0 3 * * * x\n' },
  ...over
});

test('SNAPSHOT_PATHS matches the router helper TRACKED_PATHS exactly', () => {
  const src = readFileSync('openwrt/files/usr/libexec/rpcd/flux.snapshot', 'utf8');
  const block = src.slice(
    src.indexOf('const TRACKED_PATHS = ['),
    src.indexOf('];', src.indexOf('const TRACKED_PATHS'))
  );
  const router = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(router, [...SNAPSHOT_PATHS]);
});

test('readSnapshotFile: plain file, encrypted file, wrong or missing passphrase', async () => {
  const plain = JSON.stringify(snapshot());
  assert.equal((await readSnapshotFile(plain)).id, '1797900000-0');

  const enc = JSON.stringify(await encryptSnapshot(plain, 'correct horse'));
  await assert.rejects(
    readSnapshotFile(enc),
    (e: unknown) => e instanceof SnapshotFileError && e.reason === 'passphrase'
  );
  await assert.rejects(
    readSnapshotFile(enc, 'wrong'),
    (e: unknown) => e instanceof SnapshotFileError && e.reason === 'passphrase'
  );
  assert.equal((await readSnapshotFile(enc, 'correct horse')).manifest.model, 'glinet,gl-mt6000');
});

test('readSnapshotFile refuses damaged, foreign or hostile files', async () => {
  const bad = async (text: string, what?: string) =>
    assert.rejects(
      readSnapshotFile(text),
      (e: unknown) => e instanceof SnapshotFileError && e.reason === 'invalid',
      what
    );
  await bad('not json');
  await bad(JSON.stringify({ hello: 'world' }));
  await bad(JSON.stringify(snapshot({ schema: 2 })));
  await bad(JSON.stringify(snapshot({ id: '../etc/passwd' })));
  await bad(JSON.stringify(snapshot({ files: { '/etc/shadow': 'root::0' } })), 'untracked path');
  await bad(JSON.stringify(snapshot({ files: { '/etc/config/network': 5 } })), 'non-text content');
  await bad('x'.repeat(2 * 1048576 + 1));
  // A crafted envelope asking for billions of PBKDF2 rounds would hang the browser.
  const env = await encryptSnapshot(JSON.stringify(snapshot()), 'pw');
  await assert.rejects(readSnapshotFile(JSON.stringify({ ...env, iter: 4_000_000_000 }), 'pw'), /not a Flux snapshot/);
});

test('checkSnapshotShape trims labels and keeps unknown manifests empty', () => {
  const s = checkSnapshotShape(snapshot({ label: 'x'.repeat(500), manifest: 'nope' }));
  assert.equal(s.label.length, 64);
  assert.deepEqual(s.manifest, { model: '', release: '' });
});

test('import preview: only configs that change, non-UCI files listed, device compared with board.json', async () => {
  const router = createMockRouter({
    uci: { system: { sys: { '.type': 'system', hostname: 'new-name' } } },
    handlers: { 'luci-rpc.getBoardJSON': () => ({ model: { id: 'glinet,gl-mt6000' } }) }
  });
  try {
    const snap = checkSnapshotShape(snapshot());
    const pv = await previewImported(snap);
    assert.equal(pv.sameDevice, true);
    assert.deepEqual(
      pv.plans.map((p) => p.cfg),
      ['system']
    );
    assert.deepEqual(pv.nonUciFiles, ['/etc/crontabs/root']);
    assert.ok(
      !router.calls.some((c) => c.object === 'uci' && ['set', 'add', 'delete', 'apply'].includes(c.method)),
      'preview writes nothing'
    );

    const other = checkSnapshotShape(snapshot({ manifest: { model: 'tplink,archer-c7' } }));
    await assert.rejects(stageImportedRestore(other), /tplink,archer-c7/);
    const r = await stageImportedRestore(other, { allowOtherDevice: true });
    assert.equal(r.stagedCount > 0, true);
    // Staged only: nothing is committed or applied until the user applies from the Changes Bar.
    assert.ok(!router.calls.some((c) => c.object === 'uci' && ['commit', 'apply'].includes(c.method)));
  } finally {
    router.restore();
  }
});

test('import from an unknown model (no board.json) always asks first', async () => {
  const router = createMockRouter({ uci: { system: {} }, handlers: { 'luci-rpc.getBoardJSON': () => ({}) } });
  try {
    const pv = await previewImported(checkSnapshotShape(snapshot()));
    assert.equal(pv.sameDevice, false);
  } finally {
    router.restore();
  }
});

test('USB: state, copy, read back; bad mounts and ids never reach the router', async () => {
  const router = createMockRouter({
    uci: { flux: {} },
    handlers: {
      'flux.snapshot.usb_targets': () => ({
        ok: true,
        targets: [{ mount: '/mnt/sda1', device: '/dev/sda1', fs: 'vfat', copies: ['1-0', '../x'] }],
        auto: false,
        auto_mount: ''
      }),
      'flux.snapshot.copy_usb': () => ({ ok: true }),
      'flux.snapshot.get_usb': () => ({ ok: true, snapshot: snapshot() })
    }
  });
  try {
    const st = await loadUsbState();
    assert.deepEqual(st.targets[0]?.copies, ['1-0'], 'invalid ids from the drive are dropped');
    await copySnapshotToUsb('1797900000-0', '/mnt/sda1');
    assert.equal((await readUsbSnapshot('/mnt/sda1', '1797900000-0')).id, '1797900000-0');
    const before = router.calls.length;
    await assert.rejects(copySnapshotToUsb('1797900000-0', '/mnt/../etc'));
    await assert.rejects(copySnapshotToUsb('x', '/mnt/sda1'));
    await assert.rejects(readUsbSnapshot('/tmp', '1-0'));
    assert.equal(router.calls.length, before);

    await saveUsbAuto(true, '/mnt/sda1');
    assert.deepEqual(
      { auto: router.uci.flux?.snapshot_cfg?.usb_auto, mount: router.uci.flux?.snapshot_cfg?.usb_mount },
      { auto: '1', mount: '/mnt/sda1' }
    );
    await saveUsbAuto(false, '');
    assert.equal(router.uci.flux?.snapshot_cfg?.usb_auto, '0');
  } finally {
    router.restore();
  }
});

test('USB: a refusal from the router is an error, never an empty list', async () => {
  const router = createMockRouter({ handlers: { 'flux.snapshot.usb_targets': () => ({ ok: false, error: 'busy' }) } });
  try {
    await assert.rejects(loadUsbState(), /refused.*busy/);
  } finally {
    router.restore();
  }
});

test('peerKey makes router names safe for the peer store', () => {
  assert.equal(peerKey('Living room AP'), 'Living-room-AP');
  assert.equal(peerKey('../../etc'), 'etc');
  assert.equal(peerKey('…'), 'router');
  assert.match(peerKey('x'.repeat(200)), /^x{63}$/);
});

test('exchangeWithAdoptedAps swaps latest snapshots, reports every AP, skips Monitored ones', async () => {
  const calls: { who: string; method: string; params: Record<string, unknown> }[] = [];
  const fake = (who: string, opts: { fail?: boolean; empty?: boolean } = {}): UbusClient =>
    ({
      ...defaultUbusClient,
      call: (async (object: string, method: string, params: Record<string, unknown> = {}) => {
        calls.push({ who, method, params });
        if (opts.fail) throw new Error('Beacon unreachable');
        // HW-52: this router's LAN MAC keys its copies.
        if (object === 'network.interface.lan') return { l3_device: 'br-lan' };
        if (object === 'network.device') return { macaddr: '02:AA:BB:CC:DD:01' };
        if (object !== 'flux.snapshot') return {};
        if (method === 'list') return { ok: true, snapshots: opts.empty ? [] : [{ id: '1797900000-0' }] };
        if (method === 'get') return { ok: true, snapshot: snapshot() };
        if (method === 'put_peer') return { ok: true };
        return { ok: false, error: 'unknown_method' };
      }) as UbusClient['call']
    }) as UbusClient;
  const gw = fake('gw');
  const aps: Record<string, UbusClient> = {
    '10.0.0.2': fake('ap2'),
    '10.0.0.3': fake('ap3', { fail: true }),
    '10.0.0.5': fake('ap5', { empty: true })
  };
  const rows = await exchangeWithAdoptedAps(
    [
      { ip: '10.0.0.2', name: 'Attic AP', kind: 'adopt', signedIn: true, mac: '48:8C:78:8A:E4:79' },
      { ip: '10.0.0.3', name: 'Shed', kind: 'adopt', signedIn: true, mac: '48:8C:78:8A:E4:7A' },
      { ip: '10.0.0.4', name: 'Garage', kind: 'adopt', signedIn: false, mac: '48:8C:78:8A:E4:7B' },
      { ip: '10.0.0.5', name: 'New AP', kind: 'adopt', signedIn: true, mac: '48:8C:78:8A:E4:7C' },
      { ip: '10.0.0.9', name: 'Neighbour', kind: 'mon', signedIn: true }
    ],
    'Main Router',
    { client: gw, clientFor: (ip) => aps[ip]! }
  );
  assert.deepEqual(
    rows.map((r) => [r.name, r.ok, r.sent, r.received, !!r.signIn]),
    [
      ['Attic AP', true, true, true, false],
      ['Shed', false, false, false, false],
      ['Garage', false, false, false, true],
      ['New AP', true, true, false, false]
    ]
  );
  const toAp = calls.find((c) => c.who === 'ap2' && c.method === 'put_peer');
  assert.equal(toAp?.params.from, 'Main-Router-02aabbccdd01');
  const toGw = calls.find((c) => c.who === 'gw' && c.method === 'put_peer');
  assert.equal(toGw?.params.from, 'Attic-AP-488c788ae479');
  assert.ok(!calls.some((c) => c.who === 'ap9'), 'Monitored APs are never contacted');
});

test('flux.snapshot helper: new methods registered and USB/peer input validated', () => {
  const src = readFileSync('openwrt/files/usr/libexec/rpcd/flux.snapshot', 'utf8');
  for (const m of ['usb_targets', 'copy_usb', 'get_usb', 'put_peer', 'list_peer', 'get_peer', 'delete_peer']) {
    assert.match(src, new RegExp(`method == '${m}'`), m);
  }
  assert.match(src, /lstat\(dir\)/, 'symlinked folders on a drive are refused');
  assert.match(src, /checkSnapshot\(snap\)/);
});

// HIL FB2c: an AP signed in on the Firmware page (Show copies) after it opened must count for Exchange:
// the button re-reads the mesh targets (and their sign-in state) instead of using the list from mount.
test('SnapshotPeers: Exchange re-reads the mesh targets before exchanging', () => {
  const s = readFileSync('src/components/firmware/SnapshotPeers.svelte', 'utf8');
  const ex = s.slice(s.indexOf('async function exchange()'), s.indexOf('async function lookUp()'));
  const reread = ex.indexOf('targets = await meshTargets()');
  const call = ex.indexOf('exchangeWithAdoptedAps(');
  assert.ok(reread > 0 && call > reread, 'meshTargets() is read inside exchange(), before the exchange');
  assert.doesNotMatch(ex, /exchangeWithAdoptedAps\(adopted,/, 'not the list captured at mount');
});
