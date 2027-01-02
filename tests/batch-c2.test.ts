// Regression tests for Batch C2 Gateway HIL fixes:
// PROT-03 (adblock adb_trigger), ADM-09 (peer hostname clash),
// USE-02 (vnstat 1970 clock filter), VPN-04 (UDP port forward clash), EXT-01/EXT-02 (current uplink & reset check).
import assert from 'node:assert/strict';
import test from 'node:test';
import { hostnameChangeProblem } from '../src/lib/adminView';
import { loadVnstat } from '../src/lib/history';
import { loadProtection, refreshProtection, setFeature } from '../src/lib/protection';
import { loadCurrentUplink, waitForUplink } from '../src/lib/repeater';
import type { SysCfg } from '../src/lib/system';
import { createWgServer } from '../src/lib/vpn';
import { createMockRouter } from './helpers/mockRouter';

test('PROT-03: enabling adblock sets adb_trigger to WAN interface when unset', async () => {
  const router = createMockRouter({
    uci: {
      adblock: { global: { '.type': 'adblock', adb_enabled: '0' } },
      network: { wwan: { '.type': 'interface', proto: 'dhcp' } },
      firewall: { wan: { '.type': 'zone', name: 'wan', network: ['wwan'] } }
    },
    stats: { '/usr/bin/adblock.sh': { type: 'file' } },
    handlers: {
      'network.interface.dump': () => ({
        interface: [{ interface: 'wwan', up: true, route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.0.1' }] }]
      }),
      'rc.init': () => ({})
    }
  });
  try {
    const adblock = (await loadProtection()).find((f) => f.id === 'adblock')!;
    await setFeature(adblock, true);
    assert.equal(router.uci.adblock.global?.adb_enabled, '1');
    assert.equal(router.uci.adblock.global?.adb_trigger, 'wwan');
  } finally {
    router.restore();
  }
});

test('PROT-03: refreshProtection(adblock) sets adb_trigger when adblock shipped enabled without one', async () => {
  const router = createMockRouter({
    uci: {
      adblock: { global: { '.type': 'adblock', adb_enabled: '1' } },
      network: { wan: { '.type': 'interface', proto: 'dhcp' } },
      firewall: { wan: { '.type': 'zone', name: 'wan', network: ['wan'] } }
    },
    stats: { '/usr/bin/adblock.sh': { type: 'file' } },
    handlers: {
      'network.interface.dump': () => ({
        interface: [{ interface: 'wan', up: true, route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.0.2.1' }] }]
      }),
      'rc.init': () => ({})
    }
  });
  try {
    await refreshProtection('adblock');
    assert.equal(router.uci.adblock.global?.adb_trigger, 'wan');
  } finally {
    router.restore();
  }
});

test('ADM-09: hostnameChangeProblem refuses a name already used by an access point', () => {
  const base = { hostname: 'Gateway' } as SysCfg;
  const orig = JSON.stringify(base);
  assert.match(hostnameChangeProblem({ ...base, hostname: 'Adopted-AP' }, orig, ['Adopted-AP']), /access point/i);
  assert.equal(hostnameChangeProblem({ ...base, hostname: 'Main-GW' }, orig, ['Adopted-AP']), '');
  assert.equal(hostnameChangeProblem(base, orig, ['Gateway']), '');
});

test('USE-02: loadVnstat drops implausible pre-2020 entries from an unsynced clock', async () => {
  const router = createMockRouter({
    uci: { vnstat: { cfg: { '.type': 'vnstat', interface: ['wan'] } } },
    stats: { '/usr/bin/vnstat': { type: 'file' } },
    execHandlers: [
      {
        match: (c) => c.endsWith('vnstat'),
        reply: () => ({
          code: 0,
          stdout: JSON.stringify({
            interfaces: [
              {
                name: 'wan',
                traffic: {
                  day: [
                    { date: { year: 1970, month: 1, day: 1 }, rx: 3e6, tx: 1e5 },
                    { date: { year: 2026, month: 12, day: 29 }, rx: 5e6, tx: 1e6 }
                  ],
                  month: [
                    { date: { year: 1970, month: 1 }, rx: 3e6, tx: 1e5 },
                    { date: { year: 2026, month: 12 }, rx: 5e6, tx: 1e6 }
                  ],
                  year: [
                    { date: { year: 1970 }, rx: 3e6, tx: 1e5 },
                    { date: { year: 2026 }, rx: 5e6, tx: 1e6 }
                  ]
                }
              }
            ]
          }),
          stderr: ''
        })
      }
    ]
  });
  try {
    const v = await loadVnstat();
    assert.equal(v.days.length, 1);
    assert.equal(v.weeks.length, 1);
    assert.equal(v.months.length, 1);
    assert.equal(v.years.length, 1);
    assert.equal(v.years[0]?.label, '2026');
  } finally {
    router.restore();
  }
});

test('VPN-04: createWgServer refuses a UDP port already forwarded and names the forward', async () => {
  const router = createMockRouter({
    uci: {
      network: { lan: { '.type': 'interface', proto: 'static' } },
      firewall: {
        wan_z: { '.type': 'zone', name: 'wan', network: ['wan'] },
        hil_fwd: {
          '.type': 'redirect',
          name: 'hil-udp',
          src: 'wan',
          proto: 'udp',
          src_dport: '18443',
          dest_ip: '192.168.1.50',
          enabled: '1'
        }
      }
    },
    stats: { '/lib/netifd/proto/wireguard.sh': { type: 'file' } },
    handlers: { 'network.get_proto_handlers': () => ({ wireguard: {} }) }
  });
  try {
    await assert.rejects(() => createWgServer('10.66.66.1/24', '18443'), /hil-udp/);
  } finally {
    router.restore();
  }
});

test('EXT-01/EXT-02: loadCurrentUplink reads active STA and waitForUplink ignores stale pre-apply uptime', async () => {
  let polls = 0;
  const router = createMockRouter({
    uci: {
      wireless: {
        sta0: { '.type': 'wifi-iface', mode: 'sta', network: 'wwan', ssid: 'Home-5G', disabled: '0' }
      }
    },
    handlers: {
      'network.interface.wwan.status': () => {
        polls++;
        if (polls === 1) return { up: true, uptime: 500, 'ipv4-address': [{ address: '192.168.0.5', mask: 24 }] };
        if (polls === 2) return { up: true, uptime: 502, 'ipv4-address': [{ address: '192.168.0.5', mask: 24 }] };
        return { up: true, uptime: 3, 'ipv4-address': [{ address: '192.168.0.5', mask: 24 }] };
      }
    }
  });
  try {
    const cur = await loadCurrentUplink();
    assert.deepEqual(cur, { ssid: 'Home-5G', up: true, ip: '192.168.0.5', uptime: 500 });
    const ok = await waitForUplink(1000, 10, 500);
    assert.equal(ok, true);
    assert.equal(polls, 3, 'ignored pre-apply uptime until reset');
  } finally {
    router.restore();
  }
});
