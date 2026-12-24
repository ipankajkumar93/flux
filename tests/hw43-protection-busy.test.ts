import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { loadProtection, refreshProtection, setFeature } from '../src/lib/protection';

const BINS = { '/usr/bin/adblock.sh': { type: 'file' }, '/usr/bin/banip-service.sh': { type: 'file' } };
const uci = () => ({
  adblock: { global: { '.type': 'adblock', adb_enabled: '1' } },
  banip: { global: { '.type': 'banip', ban_enabled: '1' } }
});
const busyBanip = (cmd: string) => cmd === '/etc/init.d/banip';

// Regression (HW-43, HIL 2026-12-23, VERIFIED banIP 1.9.2): with banIP's lock held its init exits 1,
// but `rc init` answered success; Flux said "Turned off" while banIP kept filtering.
test('HW-43: a refused banIP restart is reported and the setting is put back; success uses exec, not rc init', async () => {
  const r = createMockRouter({
    uci: uci(),
    stats: BINS,
    execHandlers: [{ match: busyBanip, reply: () => ({ code: 1, stdout: '', stderr: '' }) }]
  });
  try {
    const banip = (await loadProtection()).find((f) => f.id === 'banip')!;
    await assert.rejects(setFeature(banip, false), /banip is busy finishing its last run; nothing was changed/);
    assert.equal(r.uci.banip.global.ban_enabled, '1', 'uci restored to the running state');
    await assert.rejects(refreshProtection('banip'), /banip is busy finishing its last run\. Try again/);
    assert.ok(!r.calls.some((c) => c.object === 'rc' && c.method === 'init'), 'rc init is not used for banIP');
  } finally {
    r.restore();
  }
  const ok = createMockRouter({ uci: uci(), stats: BINS });
  try {
    const adblock = (await loadProtection()).find((f) => f.id === 'adblock')!;
    await setFeature(adblock, false);
    assert.equal(ok.uci.adblock.global.adb_enabled, '0');
    // adblock 4.5.11 exits 1 even after a good restart (VERIFIED), so it stays on rc init.
    assert.ok(ok.calls.some((c) => c.object === 'rc' && c.method === 'init' && c.params.name === 'adblock' && c.params.action === 'restart'));
    assert.ok(!ok.calls.some((c) => c.object === 'file' && c.method === 'exec' && String(c.params.command).includes('adblock')));
  } finally {
    ok.restore();
  }
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as { flux: { write: { file: Record<string, string[]> } } };
  for (const c of ['/etc/init.d/banip restart', '/etc/init.d/banip reload']) assert.deepEqual(acl.flux.write.file[c], ['exec'], c);
  assert.equal(acl.flux.write.file['/etc/init.d/adblock restart'], undefined, 'no unused grant');
});
