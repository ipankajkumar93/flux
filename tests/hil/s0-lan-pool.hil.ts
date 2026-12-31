// LAN-04: unusual address pools, asked by two real devices (R2 on its cable, and a Wi-Fi client of R1 on R2's radio).
import { expect, test, type Page } from '@playwright/test';
import { askDhcp } from './lib/dhcpAsk';
import { ON_AP, apBssidOf, expectColumn } from './lib/dut';
import { freeLanIp } from './lib/outside';
import { proof } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, restoreConfigs, sh, uciChanges, waitFor } from './lib/router';
import { clickIfShown, keepChanges, openRoute, signIn } from './lib/ui';
import { probeWifi } from './lib/wifiClient';

test.skip(ON_AP, 'Gateway row');
const main = (page: Page) => page.locator('.main');
const rowInput = (page: Page, label: string) =>
  main(page).locator('.form-row').filter({ hasText: label }).locator('input').first();
let before: Record<string, string> = {};
let leases = '';
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  leases = sh(GW, 'md5sum < /tmp/dhcp.leases');
});
test.afterEach(() => {
  restoreConfigs(GW, before);
  sh(GW, '/etc/init.d/dnsmasq restart; true');
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
});

async function setPool(page: Page, from: number, to: number): Promise<boolean> {
  const was = configSnapshot(GW); // an earlier pool of the same test is saved already
  await openRoute(page, 'local-network/ip-dhcp');
  await expect(main(page).locator('#lan-dhcp-from')).toBeVisible({ timeout: 30_000 });
  await main(page).locator('#lan-dhcp-from').fill(String(from));
  await main(page).locator('#lan-dhcp-to').fill(String(to));
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await page.waitForTimeout(1500);
  const refused = await page.locator('.toast-error, .toast-warn, .toast-warning').count();
  if (refused) {
    expect(changedConfigs(was, configSnapshot(GW)), 'refused: nothing written').toEqual([]);
    return false;
  }
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 6000);
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(GW) === '', 60_000)).toBe(true);
  expect(sh(GW, 'cat /var/etc/dnsmasq.conf.*')).toMatch(
    new RegExp(`dhcp-range=set:lan,192\\.168\\.1\\.${from === 1 ? '[12]' : from},192\\.168\\.1\\.${to},`)
  );
  return true;
}
/** The address a Wi-Fi client with this MAC gets; '' = none. */
function wifiAsks(mac: string): string {
  const sec = sh(GW, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.device='radio0'$/\\1/p"`)
    .split('\n')
    .find((s) => sh(GW, `uci -q get wireless.${s}.mode; uci -q get wireless.${s}.network`) === 'ap\nlan');
  if (!sec) throw new Error('no main Wi-Fi on R1 at 2.4 GHz');
  const ssid = sh(GW, `uci get wireless.${sec}.ssid`);
  const p = probeWifi(
    AP,
    'phy0',
    ssid,
    sh(GW, `uci get wireless.${sec}.key`),
    'psk',
    true,
    apBssidOf(GW, ssid, 'phy0'),
    mac
  );
  expect(p.joined, 'the device is on the Wi-Fi').toBe(true);
  return p.lease;
}

test('@mutate @lanpool LAN-04 A pool of one, and a pool with the address of the router', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  const free = freeLanIp();
  const last = Number(free.split('.')[3]);
  expect(await setPool(page, last, last), 'a pool of one is taken').toBe(true);
  const a = askDhcp({ keep: true });
  expect(a?.ip).toBe(free);
  expect(wifiAsks('02:48:04:00:00:02'), 'the second device gets nothing').toBe('');
  proof('LAN-04', 'a pool of one serves one device');
  sh(
    GW,
    `/etc/init.d/dnsmasq stop; sed -i '/ ${free.replace(/\./g, '\\.')} /d' /tmp/dhcp.leases; /etc/init.d/dnsmasq start`
  );

  expect(await setPool(page, 1, 1), 'the only address is the router itself').toBe(false);
  proof('LAN-04', "a pool with nothing but the router's own address is refused: OpenWrt would give out the next one");
  if (await setPool(page, 1, 254)) {
    for (const got of [askDhcp()?.ip ?? '', wifiAsks('02:48:04:00:00:04'), wifiAsks('02:48:04:00:00:05')]) {
      expect(got, 'an address').toMatch(/^192\.168\.1\.\d+$/);
      expect(got).not.toBe(GW);
    }
  }
  proof('LAN-04', "the router's own address in the pool is never given to a device");
  console.log(
    `LAN-04 lease file ${sh(GW, 'md5sum < /tmp/dhcp.leases') === leases ? 'as before' : 'has the test devices until they expire'}`
  );
  sh(GW, "/etc/init.d/dnsmasq stop; sed -i '/02:48:04:00:00:/d' /tmp/dhcp.leases; /etc/init.d/dnsmasq start");
});

test('@lanpool LAN-04 The pool of a /30 and of a /16 network', async ({ page }) => {
  await signIn(page, GW);
  await openRoute(page, 'local-network/ip-dhcp');
  const facts = main(page).locator('.form-row').filter({ hasText: 'Subnet & DHCP range' });
  await expect(facts).toContainText('192.168.1.', { timeout: 30_000 });
  await rowInput(page, 'Subnet mask').fill('255.255.255.252');
  // Two usable addresses, one is the router: the old pool cannot be right.
  const ends = /192\.168\.1\.(\d+)\D+192\.168\.1\.(\d+)\s*$/;
  await expect(async () => {
    const text = (await facts.innerText()).replace(/\s+/g, ' ').trim();
    const m = ends.exec(text);
    expect(/Invalid range/.test(text) || (m && Number(m[2]) <= 2), text).toBeTruthy();
  }).toPass({ timeout: 10_000 });
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  if (/Invalid range/.test(await facts.innerText()))
    await expect(page.locator('.toast').first(), 'and says what is wrong').toBeVisible();
  else await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
  expect(uciChanges(GW)).toBe('');

  await rowInput(page, 'Router address').fill('10.87.0.1');
  await rowInput(page, 'Subnet mask').fill('255.255.0.0');
  await expect(facts).toContainText('10.87.0.0/16');
  await expect(facts).not.toContainText('Invalid range');
  await expect(facts, 'the pool lies in the new network').toContainText(/10\.87\.\d+\.\d+\D+10\.87\.\d+\.\d+/);
  proof('LAN-04', 'a /30 and a /16 network show a pool that fits, or say what is wrong');
});
