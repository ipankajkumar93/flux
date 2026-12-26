import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type AclGroup = {
  read?: { ubus?: Record<string, string[]>; uci?: string[]; file?: Record<string, string[]> };
  write?: object;
};

// Regression (Phase 2, S-29 High, 2026-12-14): `network.wireless status` (netifd, 25.12 wifi-scripts:
// `config: vif.config` with `config_add_string ... 'key:wpakey'`) and `luci-rpc getWirelessDevices`
// (forwards that reply, dropping only iwinfo) both return every SSID's Wi-Fi password. The read-only
// role promises "no credential reads", so it must not have them.
test('flux-readonly cannot call anything that returns Wi-Fi keys or other secrets', () => {
  const acl = JSON.parse(
    readFileSync(join(process.cwd(), 'openwrt/files/usr/share/rpcd/acl.d/flux.json'), 'utf8')
  ) as Record<string, AclGroup>;
  const ro = acl['flux-readonly'];
  assert.ok(ro, 'flux-readonly group exists');
  const ubus = ro.read?.ubus ?? {};
  assert.equal(ubus['network.wireless'], undefined, 'network.wireless status exposes config.key');
  assert.ok(!(ubus['luci-rpc'] ?? []).includes('getWirelessDevices'), 'getWirelessDevices forwards config.key');
  assert.deepEqual(ro.read?.uci ?? [], ['system'], 'no wireless/network UCI reads (PSK, PPPoE password)');
  assert.equal(ro.read?.file, undefined, 'no file reads (WireGuard keys, shadow)');
  assert.deepEqual(Object.keys(ro.write ?? {}), [], 'no writes');
  // the fallback the read-only UI relies on for Wi-Fi clients stays available and key-free
  assert.ok((ubus['iwinfo'] ?? []).includes('assoclist'));
  assert.ok((ubus['hostapd.*'] ?? []).includes('get_clients'));
});

// S-23: without `session destroy`, signing out left a read-only session valid on the router for up to 30 minutes.
test('flux-readonly can end its own session and still has no write group', () => {
  const acl = JSON.parse(
    readFileSync(join(process.cwd(), 'openwrt/files/usr/share/rpcd/acl.d/flux.json'), 'utf8')
  ) as Record<string, AclGroup>;
  const ro = acl['flux-readonly'];
  assert.deepEqual(ro?.read?.ubus?.session, ['access', 'get', 'list', 'destroy']);
  assert.deepEqual(Object.keys(ro?.write ?? {}), []);
});
