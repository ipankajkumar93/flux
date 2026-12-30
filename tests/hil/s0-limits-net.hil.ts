// Limits of the forms that carry the network itself, on the Gateway: Internet (its Wi-Fi uplink), LAN address and DHCP
// pool, local DNS names, Wi-Fi names and passwords. Every value here must be refused with a message, nothing written.
// The WAN rows stop at the review: a value the form takes is a finding, it is never applied.
import { test, expect, type Page } from '@playwright/test';
import { DUT, expectColumn, ON_AP } from './lib/dut';
import { backTo, dnsmasqUp, expectRefused } from './lib/refused';
import { configSnapshot, sh, uciChanges } from './lib/router';
import { openBand, openRoute, pickTab, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
test.beforeAll(() => expectColumn());

const main = (page: Page) => page.locator('.main');
/** The text field of the form row with this label (the rows are not <label>s everywhere). */
const inRow = (page: Page, label: string) =>
  main(page)
    .locator('.form-row')
    .filter({ has: page.locator('.lbl', { hasText: label }) })
    .locator('input')
    .first();
const applyBtn = (page: Page) => main(page).getByRole('button', { name: 'Apply', exact: true }).first();
/** Closes whatever dialog is open without applying. */
const cancel = async (page: Page) => {
  const c = page.getByRole('dialog').getByRole('button', { name: /^(Cancel|Back)/ });
  if (await c.count()) await c.first().click();
};
let before: Record<string, string> = {};

test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(async ({ page }) => {
  await backTo(page, before);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(dnsmasqUp(), 'DNS and DHCP run at the end').toBe('up');
});

test('@mutate @limitsnet WAN-05 WAN-06 Static WAN: the LAN range, a gateway outside the subnet, own address as gateway', async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT, 'connection-vlan');
  await main(page).locator('select').first().selectOption('static');
  await expectRefused(
    page,
    before,
    [
      '192.168.1.50 255.255.255.0 192.168.1.1',
      '203.0.113.42 255.255.255.0 198.51.100.1',
      '203.0.113.42 255.255.255.0 203.0.113.42',
      '203.0.113.0 255.255.255.0 203.0.113.1',
      '203.0.113.255 255.255.255.0 203.0.113.1'
    ],
    async (v) => {
      const [ip, mask, gw] = v.split(' ') as [string, string, string];
      await inRow(page, 'IP address').fill(ip);
      await inRow(page, 'Subnet mask').fill(mask);
      await inRow(page, 'Gateway address').fill(gw);
      await applyBtn(page).click();
    },
    () => cancel(page)
  );
});

test('@mutate @limitsnet LAN-04 DHCP pool: From after To, and the network address or broadcast in the pool', async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT, 'local-network');
  const from = main(page).getByLabel(/^DHCP pool From last octet/);
  const to = main(page).getByLabel(/^DHCP pool To last octet/);
  await expect(from).toBeVisible({ timeout: 30_000 });
  await expectRefused(
    page,
    before,
    ['200 100', '0 100', '100 255', '100 300'],
    async (v) => {
      const [a, b] = v.split(' ') as [string, string];
      await from.fill(a);
      await to.fill(b);
      await applyBtn(page).click();
    },
    () => cancel(page)
  );
});

test('@mutate @limitsnet LAN-03 Router address: a range the internet uplink uses, network, broadcast and text', async ({
  page
}) => {
  test.setTimeout(300_000);
  const up = sh(DUT, 'ubus call network.interface.wwan status | jsonfilter -e \'@["ipv4-address"][0].address\'').trim();
  expect(up, 'uplink address').toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  await signIn(page, DUT, 'local-network');
  const ip = inRow(page, 'Router address');
  await expect(ip).toHaveValue(DUT, { timeout: 30_000 });
  await expectRefused(
    page,
    before,
    [up.replace(/\d+$/, '77'), '192.168.1.0', '192.168.1.255', '127.0.0.1', '224.0.0.1', '192.168.1', 'router'],
    async (v) => {
      await ip.fill(v);
      await applyBtn(page).click();
    },
    () => cancel(page)
  );
});

test('@mutate @limitsnet DNS-02 Local names: bad host names, addresses and aliases are refused', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, DUT, 'local-network');
  await pickTab(page, 'DNS & Local Names').click();
  await expectRefused(
    page,
    before,
    ['bad_name! 192.168.1.50', '-nas.lan 192.168.1.50', 'nas.lan 192.168.1.999', 'a b 192.168.1.50'],
    async (v) => {
      const at = v.lastIndexOf(' ');
      await main(page).getByRole('textbox', { name: 'Hostname', exact: true }).fill(v.slice(0, at));
      await main(page)
        .getByRole('textbox', { name: 'IP address' })
        .fill(v.slice(at + 1));
      await main(page).getByRole('button', { name: 'Add hostname' }).click();
    }
  );
  await expectRefused(page, before, ['plex.lan>', 'bad!>nas.lan', 'same.lan>same.lan'], async (v) => {
    const [alias, target] = v.split('>') as [string, string];
    await main(page).getByRole('textbox', { name: 'Alias name' }).fill(alias);
    await main(page).getByRole('textbox', { name: 'Points to hostname' }).fill(target);
    await main(page).getByRole('button', { name: 'Add alias' }).click();
  });
});

test('@mutate @limitsnet WIFI-02 WIFI-03 Wi-Fi password and name limits', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openBand(page, '2.4 GHz');
  const ssid = main(page).getByRole('textbox', { name: 'Network name (SSID)' });
  const pw = main(page).getByLabel('Password', { exact: true }).first();
  await expect(ssid).toBeVisible({ timeout: 30_000 });
  const own = await ssid.inputValue();
  const apply = () => applyBtn(page).click();
  // 11 and 64 characters, a space, a quote and an umlaut.
  await expectRefused(
    page,
    before,
    ['Abcdefg@123', `Aa1@${'x'.repeat(60)}`, 'Abc def@1234', "Abcdef'@1234", 'Abcdefü@1234'],
    async (v) => {
      await pw.fill(v);
      await apply();
    },
    () => cancel(page)
  );
  await openRoute(page, 'overview').catch(() => {});
  const ask = page.getByRole('dialog', { name: 'Unsaved changes' });
  if (await ask.isVisible()) await ask.getByRole('button', { name: 'Discard' }).click();
  await openBand(page, '2.4 GHz');
  await expect(ssid).toHaveValue(own, { timeout: 30_000 });
  // Empty, 33 bytes, and 9 emoji (36 bytes, only 9 characters).
  await expectRefused(
    page,
    before,
    ['', 'n'.repeat(33), '😀'.repeat(9)],
    async (v) => {
      await ssid.fill(v);
      await apply();
    },
    () => cancel(page)
  );
});
