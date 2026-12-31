// IoT Wi-Fi > Custom IoT subnet: a range that another network has is refused and named, a free one is used (IOT-03).
// On the Monitored AP the uplink is its LAN: there the "uplink" step uses the range of its default route.
import { test, expect, type Page } from '@playwright/test';
import { putBoth, takeBoth, type Both } from './lib/both';
import { COLUMN, DUT, PEER, apBssidOf, expectColumn, uplinkOf } from './lib/dut';
import { makeNet } from './lib/ownNet';
import { proof } from './lib/proof';
import { backTo } from './lib/refused';
import { changedConfigs, configSnapshot, sh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';

test.skip(COLUMN === 'adopted', 'IoT Wi-Fi is Managed by Gateway on an Adopted AP');
test.beforeAll(() => expectColumn());
let both: Both | undefined;
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  expect(uciGet(DUT, 'network.iot'), 'no IoT network yet').toBe('');
  both = takeBoth();
});
test.afterEach(async ({ page }) => {
  if (!both) return;
  cleanupProbe(PEER);
  await backTo(page, both[DUT]!);
  putBoth(both);
  both = undefined;
});

const main = (page: Page) => page.locator('.main');
/** Another address of the /24 that `ip` is in. */
const inRange = (ip: string) => ip.replace(/\.\d+$/, ip.endsWith('.77') ? '.78' : '.77');

async function create(page: Page, ip: string): Promise<void> {
  await openRoute(page, 'iot-wi-fi');
  const box = main(page).locator('details', { hasText: 'Custom IoT subnet' });
  if (!(await box.evaluate((d) => (d as HTMLDetailsElement).open))) await box.locator('summary').click();
  await box.locator('input.mono').fill(ip);
  await main(page).getByRole('button', { name: 'Create IoT Wi-Fi' }).click();
}

/** Refused with the reason, nothing written or staged; returns the message. */
async function refusedRange(page: Page, ip: string): Promise<string> {
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
  const before = configSnapshot(DUT);
  await create(page, ip);
  const toast = page.locator('.toast-msg').filter({ hasText: `${ip}/24 overlaps` });
  // Flux first waits for the address of a Wi-Fi uplink that is just reconnecting (HW-131).
  await expect(toast).toBeVisible({ timeout: 60_000 });
  const said = await toast.first().innerText();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(changedConfigs(before, configSnapshot(DUT)), 'nothing written').toEqual([]);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  return said;
}

test('@mutate @iotrange IOT-03 ranges in use are refused by name, a free one works', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  const guest = await makeNet(page, 'guest', DUT);
  const up = uplinkOf(DUT);
  expect(up.address, 'the router has an uplink (default route)').not.toBe('');
  const lan = uciGet(DUT, 'network.lan.ipaddr').split(/[/ ]/)[0]!;

  const said = [
    [await refusedRange(page, inRange(lan)), 'lan'],
    [await refusedRange(page, inRange(guest.ip)), 'guest'],
    [await refusedRange(page, inRange(up.address)), up.iface]
  ] as const;
  console.log(`IOT-03 ${said.map((s) => s[0]).join(' | ')}`);
  proof('IOT-03', 'an address in the LAN range is refused');
  proof('IOT-03', 'an address in the guest range is refused');
  proof('IOT-03', 'an address in the uplink range is refused');
  for (const [text, name] of said) expect(text, `names ${name}`).toMatch(new RegExp(`\\b${name}\\b`));
  proof('IOT-03', 'the message names the network that has the range');

  const used = sh(DUT, 'ip -4 route show table all');
  const free = Array.from({ length: 100 }, (_, i) => `10.77.${i + 1}`).find((n) => !used.includes(n));
  expect(free && !/\b10\.0\.0\.0\/8/.test(used), 'a free range').toBeTruthy();
  await create(page, `${free}.1`);
  await keepChanges(page, 120_000);
  expect(uciChanges(DUT)).toBe('');
  expect(uciGet(DUT, 'network.iot.ipaddr').split('/')[0]).toBe(`${free}.1`);
  // netifd makes the bridge a moment after the settings.
  expect(
    await waitFor(() => sh(DUT, 'ip -4 addr show br-iot 2>/dev/null; true').includes(`${free}.1/24`), 60_000),
    'the bridge has the address'
  ).toBe(true);
  const sec = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='iot'$/\\1/p"`)
    .split('\n')
    .find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0')!;
  const [ssid, key] = [uciGet(DUT, `wireless.${sec}.ssid`), uciGet(DUT, `wireless.${sec}.key`)];
  expect(await waitFor(() => apBssidOf(DUT, ssid) !== '', 90_000), 'on the air').toBe(true);
  await page.waitForTimeout(8000);
  const j = probeWifi(PEER, 'phy0', ssid, key, 'psk', true, apBssidOf(DUT, ssid));
  expect(j.joined, j.detail).toBe(true);
  expect(j.lease, 'an address from the chosen range').toContain(`${free}.`);
  proof('IOT-03', 'a free address is taken and an IoT device gets one from it');
});
