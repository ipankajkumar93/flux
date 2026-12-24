import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { MWAN3_BIN, loadDualWan } from '../src/lib/dualwan';

const uci = () => ({
  network: { wan: { '.type': 'interface', proto: 'dhcp' }, wanb: { '.type': 'interface', proto: 'dhcp' } },
  mwan3: { wan: { '.type': 'interface', enabled: '1', track_ip: ['1.1.1.1'] } }
});

// Regression (suspected, HIL pending 2026-12-23): apk keeps a changed /etc/config/mwan3 after `apk del mwan3`;
// Dual WAN read the leftover config as installed. Installed now also needs mwan3's program.
test('U-PKG mwan3: a leftover /etc/config/mwan3 without the mwan3 package reads as not installed', async () => {
  const leftover = createMockRouter({ uci: uci() });
  try {
    const st = await loadDualWan();
    assert.equal(st.installed, false);
    assert.equal(st.mode, 'off');
    assert.equal(st.primary, 'wan');
  } finally {
    leftover.restore();
  }
  const real = createMockRouter({ uci: uci(), stats: { [MWAN3_BIN]: { type: 'file' } } });
  try {
    const st = await loadDualWan();
    assert.equal(st.installed, true);
    assert.equal(st.trackIps, '1.1.1.1');
  } finally {
    real.restore();
  }
  assert.equal(MWAN3_BIN, '/usr/sbin/mwan3');
});
