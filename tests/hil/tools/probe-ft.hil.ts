// Dev aid: after 802.11r is on, plain WPA2 and WPA3 clients (no FT) must still join the Gateway SSID.
import { test, expect } from '@playwright/test';
import { probeWifi } from '../lib/wifiClient';
test('@probeft', () => {
  const a = probeWifi('192.168.1.2', 'phy0', 'FluxHIL-24', 'qv7Rk2mW#z9pLx4', 'psk');
  const b = probeWifi('192.168.1.2', 'phy0', 'FluxHIL-24', 'qv7Rk2mW#z9pLx4', 'sae');
  console.log('WPA2', a.joined, 'WPA3', b.joined);
  expect([a.joined, b.joined]).toEqual([true, true]);
});
