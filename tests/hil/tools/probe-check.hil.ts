// Dev aid: check the Wi-Fi client probe itself against a live SSID (right key joins, wrong key does not).
import { test, expect } from '@playwright/test';
import { probeWifi } from '../lib/wifiClient';
test('@probecheck', () => {
  const ok = probeWifi('192.168.1.2', 'phy0', 'FluxHIL-24', 'qv7Rk2mW#z9pLx4', 'psk');
  const bad = probeWifi('192.168.1.2', 'phy0', 'FluxHIL-24', 'wrong-key-123456', 'psk');
  console.log('OK', ok.joined, ok.detail.replace(/\s+/g, ' ').slice(-160));
  console.log('BAD', bad.joined, bad.detail.replace(/\s+/g, ' ').slice(-160));
  expect([ok.joined, bad.joined]).toEqual([true, false]);
});
