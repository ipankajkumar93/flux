import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { PBR_INIT, addPbrPolicy, loadVpn } from '../src/lib/vpn';

const uci = () => ({
  network: {},
  firewall: { wan: { '.type': 'zone', name: 'wan', network: ['wan'] } },
  pbr: { p1: { '.type': 'policy', name: 'Laptop', src_addr: '192.168.1.50', interface: 'wan', enabled: '1' } }
});

// Regression (suspected, HIL pending 2026-12-23): apk keeps a changed /etc/config/pbr after `apk del pbr`;
// Flux read the leftover config as an installed pbr. Installed now also needs pbr's init script.
test('U-PKG pbr: a leftover /etc/config/pbr without the pbr package reads as not installed', async () => {
  const leftover = createMockRouter({ uci: uci() });
  try {
    assert.equal((await loadVpn()).pbrInstalled, false);
  } finally {
    leftover.restore();
  }
  const real = createMockRouter({ uci: uci(), stats: { [PBR_INIT]: { type: 'file' } } });
  try {
    const st = await loadVpn();
    assert.equal(st.pbrInstalled, true);
    assert.equal(st.pbrPolicies.length, 1);
  } finally {
    real.restore();
  }
  assert.equal(PBR_INIT, '/etc/init.d/pbr');
});

// Regression (suspected, HIL pending 2026-12-23): `rc init` answers success whatever the init script exits
// with (HW-43), so a failed pbr restart read as "policy active". pbr now restarts through file.exec.
test('U-PKG pbr: a failing pbr restart is reported; success goes through file.exec, not rc init', async () => {
  const bad = createMockRouter({
    uci: uci(),
    stats: { [PBR_INIT]: { type: 'file' } },
    execHandlers: [{ match: (c, a) => c === PBR_INIT && a[0] === 'restart', reply: () => ({ code: 1, stdout: '', stderr: 'pbr: no WAN gateway' }) }]
  });
  try {
    await assert.rejects(addPbrPolicy('Phone', '192.168.1.60', 'wan'), /pbr service did not restart: pbr: no WAN gateway/);
    assert.ok(Object.values(bad.uci.pbr).some((s) => (s as { name?: string }).name === 'Phone'), 'the policy is still saved');
  } finally {
    bad.restore();
  }
  const ok = createMockRouter({ uci: uci(), stats: { [PBR_INIT]: { type: 'file' } } });
  try {
    await addPbrPolicy('Phone', '192.168.1.60', 'wan');
    assert.ok(ok.calls.some((c) => c.object === 'file' && c.method === 'exec' && c.params.command === PBR_INIT && (c.params.params as string[])[0] === 'restart'));
    assert.ok(!ok.calls.some((c) => c.object === 'rc' && c.method === 'init' && c.params.name === 'pbr'), 'rc init is not used for pbr');
  } finally {
    ok.restore();
  }
});
