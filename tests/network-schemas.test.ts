// U-R3c: wan.ts, lan.ts and apMode.ts read schema-checked replies. A reply with the wrong overall
// shape must never turn into invented settings that a later save would write for real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { loadWan, resolveWanSection } from '../src/lib/wan';
import { loadActiveLeases, loadInterfaces, loadLan } from '../src/lib/lan';
import { loadApState, savePreAdoptBackup } from '../src/lib/apMode';
import { UbusError, UBUS_MALFORMED } from '../src/lib/ubus';

const malformed = (e: unknown) => e instanceof UbusError && e.code === UBUS_MALFORMED;

test('loadWan: a garbled section reply fails instead of showing a guessed "dhcp" (C-05)', async () => {
  const router = createMockRouter({
    uci: { network: { wan: { '.type': 'interface', proto: 'pppoe' } } },
    handlers: {
      'network.interface.dump': () => ({ interface: [] }),
      'uci.get': (p, ctx) => (p.section === 'wan' ? 'garbage' : { values: ctx.uci[String(p.config)] ?? {} })
    }
  });
  try {
    await assert.rejects(loadWan(), malformed);
  } finally {
    router.restore();
  }
});

test('resolveWanSection picks the section with the live IPv4 default route; odd dump fields are ignored', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static' },
        wan: { '.type': 'interface', proto: 'dhcp' },
        wwan: { '.type': 'interface', proto: 'dhcp' }
      }
    },
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          { interface: 'wan', route: 'bogus' },
          { interface: 'wwan', route: [{ target: '0.0.0.0', nexthop: '10.0.0.1' }] }
        ]
      })
    }
  });
  try {
    assert.equal(await resolveWanSection(), 'wwan');
  } finally {
    router.restore();
  }
});

test('loadLan: a garbled section reply fails instead of showing invented LAN/DHCP defaults (C-04)', async () => {
  const router = createMockRouter({
    uci: { network: { lan: { ipaddr: '10.0.0.1/24' } }, dhcp: { lan: { start: '50' } } },
    handlers: { 'uci.get': () => 42 }
  });
  try {
    await assert.rejects(loadLan(), malformed);
  } finally {
    router.restore();
  }
});

test('loadActiveLeases skips a lease entry that is not an object instead of failing the list', async () => {
  const router = createMockRouter({
    handlers: {
      'luci-rpc.getDHCPLeases': () => ({
        dhcp_leases: [null, { macaddr: 'aa:bb:cc:dd:ee:01', ipaddr: '192.168.1.20', hostname: '*', expires: 60 }]
      })
    }
  });
  try {
    assert.deepEqual(await loadActiveLeases(), [
      { mac: 'AA:BB:CC:DD:EE:01', ip: '192.168.1.20', hostname: '', expiresSec: 60 }
    ]);
  } finally {
    router.restore();
  }
});

test('loadInterfaces keeps valid addresses and drops malformed ones', async () => {
  const router = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          {
            interface: 'lan',
            up: true,
            proto: 'static',
            device: 'br-lan',
            'ipv4-address': [{ address: '192.168.1.1', mask: 24 }, 'junk'],
            'ipv6-address': 'none',
            uptime: 5
          }
        ]
      })
    }
  });
  try {
    const [lan] = await loadInterfaces();
    assert.deepEqual(lan?.ipv4, ['192.168.1.1/24']);
    assert.deepEqual(lan?.ipv6, []);
    assert.equal(lan?.uptimeSec, 5);
  } finally {
    router.restore();
  }
});

test('savePreAdoptBackup: a reply that is not an object is a failed backup, not success', async () => {
  const router = createMockRouter({ handlers: { 'flux.mesh.save_snapshot': () => 'ok' } });
  try {
    await assert.rejects(savePreAdoptBackup(), /Could not save a backup/);
  } finally {
    router.restore();
  }
});

test('savePreAdoptBackup: ok:false or ok:0 still fails with the router message; ok:true passes', async () => {
  let reply: unknown = { ok: 0, message: 'Disk full.' };
  const router = createMockRouter({ handlers: { 'flux.mesh.save_snapshot': () => reply } });
  try {
    await assert.rejects(savePreAdoptBackup(), /Disk full\. Nothing was changed\./);
    reply = { ok: true };
    await savePreAdoptBackup();
  } finally {
    router.restore();
  }
});

test('loadApState: malformed board and rc entries read as "no data"; mode detection still works', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.2/24', device: 'br-lan' },
        wan: { '.type': 'interface', proto: 'dhcp', device: 'wan' }
      },
      dhcp: { lan: { '.type': 'dhcp', ignore: '1' } },
      wireless: {}
    },
    handlers: {
      'luci-rpc.getBoardJSON': () => 'garbage',
      'rc.list': () => ({ firewall: 'yes', odhcpd: { enabled: false } }),
      'network.interface.dump': () => ({ interface: 'none' })
    }
  });
  try {
    const st = await loadApState();
    assert.equal(st.currentMode, 'wired_ap');
    assert.equal(st.lanIp, '192.168.1.2');
    assert.equal(st.lanNetmask, '255.255.255.0');
    assert.equal(st.wanDevice, 'wan');
    assert.equal(st.firewallEnabled, true);
    assert.equal(st.odhcpdEnabled, false);
  } finally {
    router.restore();
  }
});
