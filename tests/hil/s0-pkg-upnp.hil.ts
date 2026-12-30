// PK-UPNP (Gateway R1): UPnP without miniupnpd → not-installed card → Software Install miniupnpd-nftables
// → turn on (secure mode) → miniupnpd runs; the laptop (a LAN client) asks for a real port mapping over
// NAT-PMP → the mapping is in miniupnpd's lease file, in nftables (DNAT to the laptop) and in Flux's
// table; lifetime 0 removes it. Off → miniupnpd stopped. Software Remove → world back; a leftover
// /etc/config/upnpd must read as not installed (HW-36 pattern).
import { test, expect, type Page } from '@playwright/test';
import { createSocket } from 'node:dgram';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const world = () => sh(GW, 'cat /etc/apk/world');
const configs = () => sh(GW, 'ls /etc/config');
const running = () => (trySh(GW, 'pidof miniupnpd') ?? '').trim() !== '';
const LAPTOP = '192.168.1.132';
const INT = 41234;
const EXT = 41234;
let world0 = '';
let configs0 = '';

/** NAT-PMP (RFC 6886) TCP map request from this machine; resolves with the result code and mapped port. */
function natpmp(lifetime: number): Promise<{ code: number; ext: number }> {
  return new Promise((resolve, reject) => {
    const s = createSocket('udp4');
    const req = Buffer.alloc(12);
    req.writeUInt8(0, 0);
    req.writeUInt8(2, 1); // version 0, op 2 = map TCP
    req.writeUInt16BE(INT, 4);
    req.writeUInt16BE(lifetime ? EXT : 0, 6);
    req.writeUInt32BE(lifetime, 8);
    const t = setTimeout(() => {
      s.close();
      reject(new Error('NAT-PMP: no answer'));
    }, 6000);
    s.on('message', (m) => {
      clearTimeout(t);
      s.close();
      resolve({ code: m.readUInt16BE(2), ext: m.readUInt16BE(10) });
    });
    s.bind(0, LAPTOP, () => s.send(req, 5351, GW));
  });
}

test.beforeAll(() => {
  expect(uciChanges(GW)).toBe('');
  world0 = world();
  configs0 = configs();
  expect(sh(GW, 'apk info -e miniupnpd-nftables; true').trim(), 'starts without miniupnpd').toBe('');
});
test.afterAll(() => {
  if (sh(GW, 'apk info -e miniupnpd-nftables; true').trim()) {
    console.log('PK-UPNP afterAll: stopping + removing miniupnpd');
    trySh(GW, '/etc/init.d/miniupnpd stop; apk del miniupnpd-nftables', 120_000);
  }
  if (configs() !== configs0) trySh(GW, 'rm -f /etc/config/upnpd');
  trySh(GW, 'fw4 reload >/dev/null 2>&1; true');
});

test('@mutate @pkupnp PK-UPNP UPnP: install, on, a real NAT-PMP mapping from the laptop (lease + nft + Flux), off, uninstall', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await signIn(page, GW);
  await openRoute(page, 'upnp');
  const card = main(page).locator('.not-installed');
  await expect(card).toContainText("UPnP isn't installed yet.");
  await card.getByRole('button', { name: 'Open Software ›' }).click();
  await main(page).getByRole('button', { name: 'Install miniupnpd-nftables', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Installed miniupnpd-nftables' }).first()).toBeVisible({
    timeout: 300_000
  });
  console.log(
    `PK-UPNP files: ${sh(GW, 'apk info -L miniupnpd-nftables | grep -E "sbin|init.d|config"').replace(/\n/g, ' ')}`
  );

  await openRoute(page, 'upnp');
  await expect(main(page).getByRole('heading', { name: 'UPnP Service' })).toBeVisible({ timeout: 30_000 });
  proof('PK-UPNP', 'Install brings the package and its service');
  const row = (label: string) => main(page).locator('.form-row').filter({ hasText: label });
  await row('Allow automatic port opening').locator('input[type=checkbox]').check({ force: true });
  await expect(row('Secure mode').locator('input[type=checkbox]')).toBeChecked();
  await main(page).getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.toast').filter({ hasText: /UPnP/ }).first()).toBeVisible({ timeout: 120_000 });
  expect(uciChanges(GW)).toBe('');
  console.log(
    `PK-UPNP uci: ${sh(GW, "uci show upnpd | grep -E 'enabled|enable_upnp|enable_natpmp|secure_mode|external_iface|internal_iface'").replace(/\n/g, ' ')}`
  );
  expect(sh(GW, 'uci -q get upnpd.config.enabled').trim()).toBe('1');
  expect(await waitFor(running, 30_000), 'miniupnpd running').toBe(true);
  proof('PK-UPNP', 'on with secure mode: the service runs');
  // Lab only: R1's own WAN address is private (double NAT behind the upstream router), so miniupnpd
  // refuses every mapping ("Port forwarding is impossible", NAT-PMP code 3). OpenWrt's init maps the
  // uci option external_ip to miniupnpd's ext_ip: give it a placeholder public address for the test.
  sh(
    GW,
    'uci set upnpd.config.external_ip=1.2.3.4; uci commit upnpd; /etc/init.d/miniupnpd restart >/dev/null 2>&1; true'
  );
  expect(await waitFor(running, 30_000), 'miniupnpd running').toBe(true);

  const r = await natpmp(600);
  console.log(`PK-UPNP NAT-PMP map → code ${r.code}, external ${r.ext}`);
  expect(r.code, 'NAT-PMP success').toBe(0);
  const leases = () => trySh(GW, 'cat /var/run/miniupnpd.leases /tmp/upnp.leases 2>/dev/null; true') ?? '';
  expect(await waitFor(() => leases().includes(`${LAPTOP}:${INT}`), 20_000), `lease for the laptop: ${leases()}`).toBe(
    true
  );
  const nft = sh(GW, 'nft list ruleset | grep -i "dnat" | grep -c "' + LAPTOP + '"; true').trim();
  console.log(`PK-UPNP nft DNAT rules to the laptop: ${nft}`);
  expect(Number(nft), 'a DNAT rule to the laptop').toBeGreaterThan(0);
  await page.reload();
  await expect(main(page).getByRole('heading', { name: 'Active UPnP Port Mappings' })).toBeVisible({ timeout: 30_000 });
  await expect(main(page).getByText(LAPTOP).first(), 'Flux lists the mapping').toBeVisible({ timeout: 30_000 });
  proof('PK-UPNP', 'a program opens a port: listed on the page and in the live rules');

  const del = await natpmp(0);
  expect(del.code).toBe(0);
  expect(await waitFor(() => !leases().includes(`${LAPTOP}:${INT}`), 20_000), 'mapping gone').toBe(true);
  await page.reload();
  await expect(main(page).getByText('No active UPnP port mappings right now.').first()).toBeVisible({
    timeout: 30_000
  });
  expect(sh(GW, 'nft list ruleset | grep -i "dnat" | grep -c "' + LAPTOP + '"; true').trim(), 'gone from both').toBe(
    '0'
  );
  proof('PK-UPNP', 'the program closes it: gone from both');

  await row('Allow automatic port opening').locator('input[type=checkbox]').uncheck({ force: true });
  await main(page).getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.toast').filter({ hasText: /UPnP/ }).first()).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => !running(), 30_000), 'miniupnpd stopped').toBe(true);
  expect(sh(GW, 'uci -q get upnpd.config.enabled').trim()).toBe('0');
  proof('PK-UPNP', 'off: the service is stopped');

  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('miniupnpd');
  const pkgRow = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^miniupnpd-nftables$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await pkgRow.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed miniupnpd-nftables' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  console.log(`PK-UPNP config left by apk: ${configs() !== configs0 ? sh(GW, 'ls -la /etc/config/upnpd') : 'none'}`);
  await openRoute(page, 'upnp');
  await expect(main(page).locator('.not-installed'), 'not installed after removal').toContainText(
    "UPnP isn't installed yet."
  );
  proof('PK-UPNP', 'Remove puts the package list back');
});
