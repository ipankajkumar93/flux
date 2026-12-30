// Every page opens at every width without errors and without sideways scrolling.
import { test, expect } from '@playwright/test';
import { cardOverflow, hiddenFocus, signIn, squeezed, watchErrors } from './helpers';

const PAGES = [
  'overview',
  'setup-wizard',
  'devices',
  'main-wi-fi',
  'wi-fi-schedule',
  'guest-wi-fi',
  'iot-wi-fi',
  'channel-scanner',
  'operation-mode',
  'extend-wi-fi',
  'mesh-wi-fi',
  'beacons',
  'connection-vlan',
  'dual-wan',
  'dynamic-dns',
  'ipv6',
  'local-network',
  'network-segments',
  'live-monitor',
  'speed-uptime',
  'usage-history',
  'sqm',
  'packet-steering',
  'protection-adblock',
  'parental-controls',
  'port-forwarding',
  'dmz',
  'upnp',
  'firewall-offload',
  'access-map',
  'wireguard-openvpn',
  'tailscale',
  'usb-storage',
  'services-tasks',
  'network-doctor',
  'config-health',
  'diagnostics',
  'firmware-backup',
  'software',
  'administration',
  'alerts',
  'change-history',
  'led-config',
  'system-log'
];

test('every page opens without errors and fits the width', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = watchErrors(page);
  const outside: string[] = [];
  await signIn(page);
  for (const id of PAGES) {
    await page.evaluate((h) => (location.hash = h), id);
    await expect(page.locator('.main h1').first(), id).toBeVisible();
    await page.waitForTimeout(400); // let the page's first ubus calls settle
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `#${id} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(1);
    outside.push(
      ...[...(await cardOverflow(page)), ...(await squeezed(page)), ...(await hiddenFocus(page))].map(
        (o) => `#${id}: ${o}`
      )
    );
  }
  expect(outside, 'elements running out of their card squeezed, or focusable while hidden').toEqual([]);
  expect(errors).toEqual([]);
});
