import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { UPNP_DAEMON, canonicalLeasePath, loadUpnp } from '../src/lib/upnp';

// Regression (HW-37, HIL 2026-12-23, VERIFIED 25.12.7): /var -> /tmp and rpcd checks file ACLs on the
// resolved path, so reading /var/run/miniupnpd.leases was refused and the mappings table stayed empty
// while miniupnpd had a live NAT-PMP mapping (lease + nft DNAT on R1).
test('HW-37: UPnP leases are read from the /tmp path rpcd actually checks, and the ACL grants it', async () => {
  assert.equal(canonicalLeasePath('/var/run/miniupnpd.leases'), '/tmp/run/miniupnpd.leases');
  assert.equal(canonicalLeasePath('/tmp/upnp.leases'), '/tmp/upnp.leases');
  const r = createMockRouter({
    uci: { upnpd: { config: { '.type': 'upnpd', enabled: '1', upnp_lease_file: '/var/run/miniupnpd.leases' } } },
    stats: { [UPNP_DAEMON]: { type: 'file' } },
    files: { '/tmp/run/miniupnpd.leases': 'TCP:41234:192.168.1.132:41234:1798024496:NAT-PMP 41234 TCP\n' }
  });
  try {
    const st = await loadUpnp();
    assert.equal(st.leases.length, 1);
    assert.deepEqual({ ...st.leases[0] }, { proto: 'TCP', extPort: '41234', intIp: '192.168.1.132', intPort: '41234', desc: 'NAT-PMP 41234 TCP' });
  } finally {
    r.restore();
  }
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as { flux: { read: { file: Record<string, string[]> } } };
  assert.deepEqual(acl.flux.read.file['/tmp/run/miniupnpd.leases'], ['read'], 'read-only grant on the resolved path');
});

// Regression (HW-37b, HIL 2026-12-23): apk keeps a changed /etc/config/upnpd after `apk del
// miniupnpd-nftables`; Flux kept offering UPnP (Apply would fail on the missing init script).
test('HW-37b: a leftover /etc/config/upnpd without miniupnpd reads as not installed', async () => {
  const r = createMockRouter({ uci: { upnpd: { config: { '.type': 'upnpd', enabled: '1' } } } });
  try {
    const st = await loadUpnp();
    assert.equal(st.installed, false);
    assert.equal(st.enabled, false);
  } finally {
    r.restore();
  }
});
