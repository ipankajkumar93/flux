import test from 'node:test';
import assert from 'node:assert/strict';
import { loadUsb, setSmb } from '../src/lib/usb';
import { createMockRouter } from './helpers/mockRouter';

// Regression (Phase 3, C-71 High, 2026-12-15): with no share named "Flux", the first share found
// (e.g. one made in LuCI) was adopted: turning SMB off deleted it, turning it on overwrote it with
// name=Flux and guest write access.
test('Flux only manages its own "Flux" SMB share and never touches others', async () => {
  const media = { '.type': 'share', name: 'Media', path: '/mnt/sda1/media', read_only: 'yes' };
  const router = createMockRouter({
    uci: { ksmbd: { m1: { ...media } } },
    stats: { '/usr/sbin/ksmbd.mountd': { type: 'file' }, '/mnt/sda1': { type: 'directory' } }, // U-PKG: ksmbd installed
    handlers: { 'file.exec': () => ({ code: 0 }), 'file.read': () => ({ data: '' }) }
  });
  try {
    const usb = await loadUsb();
    assert.equal(usb.smb.enabled, false, 'a LuCI share is not "Flux sharing is on"');
    assert.equal(usb.smb.id, null);

    await setSmb(true, '/mnt/sda1', usb.smb.id, 'ksmbd');
    assert.deepEqual(router.uci.ksmbd.m1, media, 'LuCI share unchanged');
    assert.ok(
      Object.values(router.uci.ksmbd).some((s: { name?: string }) => s.name === 'Flux'),
      'Flux share added'
    );

    await assert.rejects(() => setSmb(false, '', 'm1', 'ksmbd'), /not Flux/);
    assert.deepEqual(router.uci.ksmbd.m1, media, 'refused to delete a share Flux does not own');
  } finally {
    router.restore();
  }
});
