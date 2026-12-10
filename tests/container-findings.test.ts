// Regression tests for the bugs found by running Flux against real OpenWrt 25.12.6
// (and checked on 24.10.5) rootfs containers. Each case mirrors a recorded router answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { wirelessStatus, wifiHardwareAbsent } from '../src/lib/net';
import { getLocalTime } from '../src/lib/system';
import { isDaemon, listServices } from '../src/lib/services';
import { isRoutineErrLevelMessage } from '../src/lib/doctor';
import { describeLanChanges, type LanCfg } from '../src/lib/lan';
import { describePortForward } from '../src/lib/firewall';

test('a router without Wi-Fi reports "no radios", not an error', async () => {
  const router = createMockRouter();
  try {
    // 25.12.6 x86/64 without Wi-Fi: network.wireless is not registered (uhttpd answers
    // JSON-RPC -32000 "Object not found") and luci-rpc.getWirelessDevices is NOT_FOUND.
    router.handlers['network.wireless.status'] = () => { throw new Error('Object not found'); };
    router.handlers['luci-rpc.getWirelessDevices'] = () => ubusError(4);
    assert.deepEqual(await wirelessStatus(), {});
    assert.equal(await wifiHardwareAbsent(), true);

    // A timeout must never be mistaken for "no Wi-Fi": radios may exist.
    router.handlers['network.wireless.status'] = () => ubusError(7);
    router.handlers['luci-rpc.getWirelessDevices'] = () => ubusError(7);
    await assert.rejects(wirelessStatus());
    assert.equal(await wifiHardwareAbsent(), false);

    // ACL denial: same, never "absent".
    router.handlers['network.wireless.status'] = () => ubusError(6);
    router.handlers['luci-rpc.getWirelessDevices'] = () => ubusError(6);
    assert.equal(await wifiHardwareAbsent(), false);

    // Radios present.
    router.handlers['network.wireless.status'] = () => ({ radio0: { up: true, interfaces: [] } });
    assert.equal(await wifiHardwareAbsent(), false);
  } finally {
    router.restore();
  }
});

test('router clock uses luci.getUnixtime (25.12) and falls back to luci.getLocaltime (24.10)', async () => {
  const router = createMockRouter();
  try {
    router.handlers['luci.getUnixtime'] = () => ({ result: 1796917458 });
    assert.equal(await getLocalTime(), 1796917458);

    router.handlers['luci.getUnixtime'] = () => ubusError(3); // METHOD_NOT_FOUND on 24.10.5
    router.handlers['luci.getLocaltime'] = () => ({ result: 1796920100 });
    assert.equal(await getLocalTime(), 1796920100);

    router.handlers['luci.getUnixtime'] = () => ubusError(6); // ACL denial: no second guess
    router.calls.length = 0;
    assert.equal(await getLocalTime(), null);
    assert.ok(!router.calls.some((c) => c.method === 'getLocaltime'));
  } finally {
    router.restore();
  }
});

test('services without a background process are not reported as stopped', async () => {
  // Shapes recorded on 25.12.6: rc.list + service.list.
  assert.equal(isDaemon({ enabled: true, running: true }, { instances: { i: { running: true } } }, true), true);
  assert.equal(isDaemon({ enabled: true, running: false, start: 19 }, {}, true), false, 'firewall (fw4)');
  assert.equal(isDaemon({ enabled: true, start: 10, stop: 90 }, undefined, true), false, 'boot: no running key');
  assert.equal(isDaemon({ enabled: true, running: false }, { instances: {} }, true), true, 'daemon that is stopped');
  assert.equal(isDaemon({ enabled: true, running: false }, undefined, false), true, 'service.list not granted: assume daemon');

  const router = createMockRouter();
  try {
    router.handlers['rc.list'] = () => ({
      cron: { enabled: true, running: true, start: 50 },
      firewall: { enabled: true, running: false, start: 19 },
      boot: { enabled: true, start: 10, stop: 90 },
      odhcpd: { enabled: true, running: false, start: 35 }
    });
    router.handlers['service.list'] = () => ({
      cron: { instances: { instance1: { running: true } } },
      firewall: {},
      odhcpd: { instances: { instance1: { running: false } } }
    });
    const { services } = await listServices();
    const by = Object.fromEntries(services.map((s) => [s.name, s]));
    assert.equal(by.cron.daemon, true);
    assert.equal(by.firewall.daemon, false);
    assert.equal(by.boot.daemon, false);
    assert.equal(by.odhcpd.daemon, true);
    assert.equal(by.odhcpd.running, false);
  } finally {
    router.restore();
  }
});

test('Network Doctor ignores routine BusyBox err-level messages only', () => {
  assert.equal(isRoutineErrLevelMessage('crond[915]: crond (busybox 1.37.0) started, log level 7'), true);
  assert.equal(isRoutineErrLevelMessage('passwd: password for root changed by root'), true);
  assert.equal(isRoutineErrLevelMessage('crond[915]: USER root pid 2201 cmd /sbin/thing failed'), false);
  assert.equal(isRoutineErrLevelMessage('hostapd: wlan0: STA aa:bb:cc:dd:ee:ff IEEE 802.11: disassociated'), false);
  assert.equal(isRoutineErrLevelMessage('passwd: Authentication token manipulation error'), false);
});

test('LAN review lists exactly what changes, before and after', () => {
  const prev: LanCfg = { ipaddr: '192.168.1.1', netmask: '255.255.255.0', dhcp: true, start: '100', limit: '150', leasetime: '12h', dhcpDnsOption: '' };
  assert.deepEqual(describeLanChanges(prev, { ...prev }, '192.168.1.'), []);
  assert.deepEqual(describeLanChanges(prev, { ...prev, start: '110', limit: '140' }, '192.168.1.'),
    ['DHCP pool: 192.168.1.100 – 192.168.1.249 → 192.168.1.110 – 192.168.1.249']);
  const moved = describeLanChanges(prev, { ...prev, ipaddr: '10.0.0.1', dhcp: false }, '10.0.0.');
  assert.deepEqual(moved, ['Router address: 192.168.1.1 → 10.0.0.1', 'Hand out addresses (DHCP): on → off']);
});

test('port forward description names port, target and exposure', () => {
  assert.equal(
    describePortForward({ proto: 'tcp', port: '25565', destPort: '25565', destIp: '192.168.1.254', srcIp: '' }, '10.99.0.2', 'nas'),
    'TCP port 25565 on 10.99.0.2 → nas (192.168.1.254):25565, reachable from anywhere on the internet');
  assert.equal(
    describePortForward({ proto: 'tcp udp', port: '8443', destPort: '', destIp: '192.168.1.5', srcIp: '203.0.113.9' }),
    'TCP/UDP port 8443 on the WAN address → 192.168.1.5:8443, reachable only from 203.0.113.9');
});

test('rpcd ACL uses permission names rpcd actually checks', () => {
  const acl = JSON.parse(readFileSync(new URL('../openwrt/files/usr/share/rpcd/acl.d/flux.json', import.meta.url), 'utf8'));
  for (const [group, def] of Object.entries<any>(acl)) {
    for (const side of ['read', 'write']) {
      for (const [path, perms] of Object.entries<any>(def?.[side]?.file ?? {})) {
        // rpcd-mod-file checks read/write/exec/list; file.stat needs "list"
        // (verified on 24.10.5 and 25.12.6). A "stat" grant is silently ignored.
        for (const p of perms) assert.ok(['read', 'write', 'exec', 'list'].includes(p), `${group}.${side}.file["${path}"] uses unknown permission "${p}"`);
      }
    }
  }
  assert.ok(acl.flux.read.ubus.luci.includes('getUnixtime'), '25.12 clock method is granted');
  assert.deepEqual(acl.flux.read.ubus.service, ['list']);
  assert.deepEqual(acl.flux.read.file['/bin/ping'], ['list']);
});
