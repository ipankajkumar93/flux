// Every page opens at every width without errors and without sideways scrolling.
import { test, expect } from '@playwright/test';
import { cardOverflow, signIn, squeezed, watchErrors } from './helpers';

const PAGES = [
  'map',
  'wizard',
  'devices',
  'wireless',
  'wifischedule',
  'guest',
  'iot',
  'channels',
  'apmode',
  'extend',
  'mesh',
  'beacons',
  'wan',
  'dualwan',
  'ddns',
  'ipv6',
  'lan',
  'segments',
  'traffic',
  'speedlog',
  'usage',
  'qos',
  'aiprotect',
  'parental',
  'portfwd',
  'dmz',
  'upnp',
  'firewall',
  'accessmap',
  'vpn',
  'tailscale',
  'usb',
  'services',
  'doctor',
  'health',
  'diag',
  'firmware',
  'software',
  'admin',
  'alerts',
  'history',
  'leds',
  'log'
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
    outside.push(...[...(await cardOverflow(page)), ...(await squeezed(page))].map((o) => `#${id}: ${o}`));
  }
  expect(outside, 'elements running out of their card or squeezed').toEqual([]);
  expect(errors).toEqual([]);
});
