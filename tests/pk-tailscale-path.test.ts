import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { TAILSCALE_PATHS, loadTailscale, tailscaleDown, tailscaleUp } from '../src/lib/tailscale';

const STATUS = JSON.stringify({ BackendState: 'Running', Self: { HostName: 'router', TailscaleIPs: ['100.64.0.1'], OS: 'linux', Online: true } });

// Regression (suspected, HIL pending 2026-12-23): Flux ran file.exec with a bare `tailscale`, but the rpcd
// ACL grants exec only on /usr/sbin/tailscale and /usr/bin/tailscale. The CLI is now found by file.stat
// and run by its absolute path.
test('U-PKG tailscale: the CLI is exec\'d by the absolute path the router has', async () => {
  for (const bin of TAILSCALE_PATHS) {
    const r = createMockRouter({
      stats: { [bin]: { type: 'file' } },
      execHandlers: [{ match: (c, a) => c === bin && a[0] === 'status', reply: () => ({ code: 0, stdout: STATUS, stderr: '' }) }]
    });
    try {
      const st = await loadTailscale();
      assert.equal(st.installed, true, bin);
      assert.equal(st.state, 'running');
      await tailscaleUp();
      await tailscaleDown();
      const cmds = r.calls.filter((c) => c.object === 'file' && c.method === 'exec').map((c) => c.params.command);
      assert.deepEqual(cmds, [bin, bin, bin], 'every call uses the absolute path');
    } finally {
      r.restore();
    }
  }
});

test('U-PKG tailscale: no CLI on the router reads as not installed and nothing is exec\'d', async () => {
  const r = createMockRouter();
  try {
    const st = await loadTailscale();
    assert.equal(st.installed, false);
    assert.match(st.reason, /not installed/);
    await assert.rejects(tailscaleUp(), /not installed/);
    await assert.rejects(tailscaleDown(), /not installed/);
    assert.ok(!r.calls.some((c) => c.object === 'file' && c.method === 'exec'));
  } finally {
    r.restore();
  }
});

test('U-PKG tailscale: every command Flux runs is granted by the ACL for both paths', () => {
  const acl = readFileSync(new URL('../openwrt/files/usr/share/rpcd/acl.d/flux.json', import.meta.url), 'utf8');
  for (const bin of TAILSCALE_PATHS) {
    for (const cmd of ['status --json', 'up --accept-routes --timeout=5s', 'down']) {
      assert.ok(acl.includes(`"${bin} ${cmd}": ["exec"]`), `${bin} ${cmd}`);
    }
  }
});
