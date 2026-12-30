import test from 'node:test';
import assert from 'node:assert/strict';
import { isEssentialPackage, removePackage } from '../src/lib/software';
import { createMockRouter } from './helpers/mockRouter';

test('isEssentialPackage: packages that keep the router reachable and manageable', () => {
  for (const p of [
    'rpcd',
    'rpcd-mod-file',
    'uhttpd',
    'uhttpd-mod-ubus',
    'dropbear',
    'netifd',
    'firewall4',
    'base-files',
    'busybox',
    'procd',
    'ubus',
    'ubusd',
    'uci',
    'apk-mbedtls',
    'flux',
    'flux-full',
    'flux-mesh',
    'dnsmasq',
    'dnsmasq-full',
    'odhcpd-ipv6only',
    'wpad-basic-mbedtls',
    'wpad-mbedtls',
    'wpad',
    'hostapd-common',
    'wpa-supplicant'
  ]) {
    assert.equal(isEssentialPackage(p), true, p);
  }
  for (const p of ['tailscale', 'adblock', 'luci-app-sqm', 'wireguard-tools', 'rpcdx', 'apkx', 'wpadx']) {
    assert.equal(isEssentialPackage(p), false, p);
  }
});

// Regression (Phase 2, S-27 High, 2026-12-14): removePackage only checked the name's format, so one
// confirm could `apk del rpcd` / `uhttpd` / `dropbear` and cut off every way to manage the router.
test('removePackage refuses essential packages without calling apk', async () => {
  const router = createMockRouter({});
  try {
    await assert.rejects(() => removePackage('apk', 'rpcd'), /keeps this router reachable/);
    await assert.rejects(() => removePackage('apk', ' uhttpd '), /keeps this router reachable/);
    assert.ok(!router.calls.some((c) => c.object === 'file' && c.method === 'exec'));
  } finally {
    router.restore();
  }
});

// Regression (HW-79 High, HIL 2026-12-29): the running Wi-Fi service could be removed after a plain "Remove?".
test('HW-79: the Wi-Fi service cannot be removed; apk is not called', async () => {
  const router = createMockRouter({});
  try {
    await assert.rejects(() => removePackage('apk', 'wpad-mbedtls'), /will not remove it/);
    assert.ok(!router.calls.some((c) => c.object === 'file' && c.method === 'exec'));
  } finally {
    router.restore();
  }
});
