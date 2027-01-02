import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { KSMBD_BIN, MINIDLNA_BIN, loadUsb, setDlna, setSmb } from '../src/lib/usb';

const uci = () => ({
  ksmbd: { s1: { '.type': 'share', name: 'Flux', path: '/mnt/sda1' } },
  minidlna: { config: { '.type': 'minidlna', enabled: '1', media_dir: ['/mnt/sda1'] } }
});
const files = { '/proc/mounts': '/dev/sda1 /mnt/sda1 ext4 rw 0 0\n' };
const BINS = { [KSMBD_BIN]: { type: 'file' }, [MINIDLNA_BIN]: { type: 'file' }, '/mnt/sda1': { type: 'directory' } };

// Regression (suspected, HIL pending 2026-12-23): apk keeps changed /etc/config/ksmbd and /etc/config/minidlna
// after `apk del`; USB apps read the leftovers as installed. Installed now also needs the server program.
test('U-PKG usb: leftover ksmbd/minidlna configs without the packages read as not installed', async () => {
  const leftover = createMockRouter({ uci: uci(), files });
  try {
    const st = await loadUsb();
    assert.equal(st.smb.installed, false);
    assert.equal(st.smb.id, null);
    assert.equal(st.dlna.installed, false);
    assert.equal(st.dlna.id, null);
  } finally {
    leftover.restore();
  }
  const real = createMockRouter({ uci: uci(), files, stats: BINS });
  try {
    const st = await loadUsb();
    assert.deepEqual([st.smb.installed, st.smb.enabled, st.smb.id, st.smb.server], [true, true, 's1', 'ksmbd']);
    assert.deepEqual([st.dlna.installed, st.dlna.enabled, st.dlna.id], [true, true, 'config']);
  } finally {
    real.restore();
  }
  assert.equal(KSMBD_BIN, '/usr/sbin/ksmbd.mountd');
  assert.equal(MINIDLNA_BIN, '/usr/sbin/minidlnad');
});

// Regression (suspected, HIL pending 2026-12-23): init restart/stop/enable failures were swallowed
// (`.catch(() => {})` and no exit-code check), so a server that did not start read as "File sharing on".
test('U-PKG usb: a failed init restart, stop or enable is reported, not swallowed', async () => {
  const failing = (cmd: string, action: string) => createMockRouter({
    uci: uci(), files, stats: BINS,
    execHandlers: [{ match: (c, a) => c === cmd && a[0] === action, reply: () => ({ code: 1, stdout: '', stderr: `${action} failed` }) }]
  });
  const cases: Array<[string, string, () => Promise<void>, RegExp]> = [
    ['/etc/init.d/ksmbd', 'restart', () => setSmb(true, '/mnt/sda1', 's1', 'ksmbd'), /Settings saved, but ksmbd did not restart: restart failed/],
    ['/etc/init.d/ksmbd', 'enable', () => setSmb(true, '/mnt/sda1', 's1', 'ksmbd'), /ksmbd did not enable: enable failed/],
    ['/etc/init.d/ksmbd', 'reload', () => setSmb(false, '', 's1', 'ksmbd'), /ksmbd did not reload: reload failed/],
    ['/etc/init.d/minidlna', 'restart', () => setDlna(true, '/mnt/sda1', 'config'), /minidlna did not restart: restart failed/],
    ['/etc/init.d/minidlna', 'stop', () => setDlna(false, '', 'config'), /minidlna did not stop: stop failed/],
    ['/etc/init.d/minidlna', 'enable', () => setDlna(true, '/mnt/sda1', 'config'), /minidlna did not enable: enable failed/]
  ];
  for (const [cmd, action, run, msg] of cases) {
    const r = failing(cmd, action);
    try {
      await assert.rejects(run(), msg, `${cmd} ${action}`);
    } finally {
      r.restore();
    }
  }
  // A ubus-level failure (e.g. ACL denied) is reported too.
  const denied = createMockRouter({ uci: uci(), files, stats: BINS, handlers: { 'file.exec': () => ({ __ubusStatus: 6 }) } });
  try {
    await assert.rejects(setDlna(true, '/mnt/sda1', 'config'), /minidlna did not restart/);
  } finally {
    denied.restore();
  }
  const ok = createMockRouter({ uci: uci(), files, stats: BINS });
  try {
    await setSmb(true, '/mnt/sda1', 's1', 'ksmbd');
    await setDlna(false, '', 'config');
    assert.equal(ok.uci.minidlna.config.enabled, '0');
  } finally {
    ok.restore();
  }
});

test('USB-04: sharing a missing path or non-directory file is refused before touching UCI', async () => {
  const router = createMockRouter({
    uci: uci(),
    files,
    stats: { ...BINS, '/mnt/sda1/file.txt': { type: 'file' } }
  });
  try {
    await assert.rejects(() => setSmb(true, '/mnt/sda1/no-such-folder', 's1', 'ksmbd'), /folder.*does not exist/i);
    await assert.rejects(() => setSmb(true, '/mnt/sda1/file.txt', 's1', 'ksmbd'), /folder.*does not exist/i);
    await assert.rejects(() => setDlna(true, '/mnt/sda1/no-such-folder', 'config'), /folder.*does not exist/i);
    assert.ok(!router.calls.some((c) => c.object === 'uci' && ['set', 'add', 'apply'].includes(c.method)));
  } finally {
    router.restore();
  }
});

test('U-PKG usb: the USB screen toasts the error it was given, not only a generic line', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/screens/UsbApps.svelte', import.meta.url), 'utf8');
  assert.match(src, /catch \(e\) \{ toast\(errorText\(e, tr\('usbApps\.couldNotUpdateFileSharing'/);
  assert.match(src, /catch \(e\) \{ toast\(errorText\(e, tr\('usbApps\.couldNotUpdateMediaServer'/);
});
