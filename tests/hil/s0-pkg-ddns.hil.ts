// PK-DDNS (Gateway R1): Dynamic DNS without ddns-scripts → not-installed card → Software Install
// ddns-scripts → Add a DuckDNS hostname → uci service on the live WAN section (wwan) → the ddns-scripts
// updater really runs for that section (process + its log: the IP it detected and the update it tried;
// no real DuckDNS account, so the provider's answer is not checked) → Pause stops it → Remove deletes
// the section byte-exact → Software Remove → world back; a leftover /etc/config/ddns reported.
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const world = () => sh(GW, 'cat /etc/apk/world');
const configs = () => sh(GW, 'ls /etc/config');
const HOST = 'fluxhil.duckdns.org';
const SEC = 'fluxhil_duckdns_org';
const updater = () =>
  (trySh(GW, `ps w | grep -v grep | grep dynamic_dns_updater | grep -- '${SEC}'; true`) ?? '').trim();
let world0 = '';
let configs0 = '';

test.beforeAll(() => {
  expect(uciChanges(GW)).toBe('');
  world0 = world();
  configs0 = configs();
  expect(sh(GW, 'apk info -e ddns-scripts; true').trim(), 'starts without ddns-scripts').toBe('');
});
test.afterAll(() => {
  if (sh(GW, 'apk info -e ddns-scripts; true').trim()) {
    console.log('PK-DDNS afterAll: stopping + removing ddns-scripts');
    trySh(GW, '/etc/init.d/ddns stop; apk del ddns-scripts', 120_000);
  }
  if (configs() !== configs0) trySh(GW, 'rm -f /etc/config/ddns');
  trySh(GW, 'rm -rf /var/log/ddns /var/run/ddns');
});

test('@mutate @pkddns PK-DDNS DDNS: install, add a DuckDNS hostname, the updater runs for it, pause, remove, uninstall', async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await openRoute(page, 'dynamic-dns');
  const card = main(page).locator('.not-installed');
  await expect(card).toContainText("Dynamic DNS isn't installed yet.");
  await card.getByRole('button', { name: 'Open Software ›' }).click();
  await main(page).getByRole('button', { name: 'Install ddns-scripts', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Installed ddns-scripts' }).first()).toBeVisible({
    timeout: 300_000
  });
  const stock = sh(GW, 'uci show ddns');

  await openRoute(page, 'dynamic-dns');
  await expect(main(page).getByRole('heading', { name: 'Hostnames' })).toBeVisible({ timeout: 30_000 });
  const rows0 = await main(page).locator('.devrow2').allInnerTexts();
  console.log(`PK-DDNS entries after install: ${rows0.map((r) => r.replace(/\s+/g, ' ')).join(' | ')}`);
  await main(page).getByRole('button', { name: '+ Add a hostname' }).click();
  const prov = main(page).locator('.form-row').filter({ hasText: 'Provider' }).getByRole('combobox');
  const opts = await prov.locator('option').allTextContents();
  console.log(`PK-DDNS providers offered: ${opts.length}`);
  const offered = await prov.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
  const onRouter = sh(GW, 'ls /usr/share/ddns/default /usr/share/ddns/custom 2>/dev/null | sed -n "s/\\.json$//p"')
    .split('\n')
    .filter(Boolean);
  const dead = offered.filter((v) => !onRouter.includes(v));
  console.log(
    `PK-DDNS router has ${onRouter.length} provider files; offered but not on the router: ${dead.join(', ') || 'none'}`
  );
  expect(dead, 'HW-38: nothing offered that the router cannot run').toEqual([]);
  expect(new Set(offered).size, 'HW-38: every provider file on the router is offered').toBe(new Set(onRouter).size);
  proof('PK-DDNS', 'every provider of the router is offered');
  await prov.selectOption('duckdns.org');
  await main(page).locator('.form-row').filter({ hasText: 'Hostname' }).locator('input').fill(HOST);
  await main(page)
    .locator('.form-row')
    .filter({ hasText: 'Password / token' })
    .locator('input')
    .fill('hil-token-not-real');
  await main(page).getByRole('button', { name: 'Add hostname' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'DDNS entry added' }).first()).toBeVisible({
    timeout: 120_000
  });
  expect(uciChanges(GW)).toBe('');
  const u = sh(GW, `uci show ddns.${SEC}`);
  console.log(`PK-DDNS uci:\n${u}`);
  expect(u).toContain(`ddns.${SEC}=service`);
  expect(u).toContain(`.service_name='duckdns.org'`);
  expect(u).toContain(`.lookup_host='${HOST}'`);
  expect(u).toContain(`.interface='wwan'`);
  expect(u).toContain(`.enabled='1'`);
  expect(await waitFor(() => updater() !== '', 60_000), 'ddns-scripts updater running for the section').toBe(true);
  console.log(`PK-DDNS updater: ${updater()}`);
  const log = () => trySh(GW, `cat /var/log/ddns/${SEC}.log 2>/dev/null; true`) ?? '';
  await waitFor(() => /Detect|IP|ERROR|WARN/i.test(log()), 60_000);
  console.log(`PK-DDNS updater log (tail):\n${log().split('\n').slice(-25).join('\n')}`);
  expect(log(), 'the updater read our section').toMatch(
    new RegExp(SEC.replace(/_/g, '.') + '|' + HOST.replace(/\./g, '\\.') + '|duckdns', 'i')
  );

  const own = sh(GW, 'ubus call network.interface.wwan status | jsonfilter -e \'@["ipv4-address"][0].address\'').trim();
  expect(own, 'the lab uplink has a private address').toMatch(/^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./);
  expect(
    await waitFor(() => log().includes(own) && /private|invalid|ERROR/i.test(log()), 60_000),
    'refused in its log'
  ).toBe(true);
  proof('PK-DDNS', 'a new name: the updater runs for the uplink and refuses the private address of the lab');

  const row = main(page).locator('.devrow2').filter({ hasText: HOST });
  await expect(row).toContainText('Active');
  await row.locator('input[type=checkbox]').uncheck({ force: true });
  await expect(page.locator('.toast').first()).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => sh(GW, `uci -q get ddns.${SEC}.enabled`).trim() === '0', 30_000)).toBe(true);
  expect(await waitFor(() => updater() === '', 60_000), 'updater stopped after Pause').toBe(true);
  proof('PK-DDNS', 'Pause ends the updater');

  await row.getByRole('button', { name: 'Remove' }).click();
  const dlg = page.getByRole('dialog');
  if (await dlg.isVisible().catch(() => false)) await dlg.getByRole('button', { name: /Remove/ }).click();
  await expect(page.locator('.toast').filter({ hasText: 'DDNS entry removed' }).first()).toBeVisible({
    timeout: 120_000
  });
  expect(sh(GW, 'uci show ddns'), 'config back to the stock file').toBe(stock);
  proof('PK-DDNS', "Remove: the configuration is the package's own again");

  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('ddns-scripts');
  const pkgRow = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^ddns-scripts$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await pkgRow.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed ddns-scripts' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  console.log(`PK-DDNS config left by apk: ${configs() !== configs0 ? sh(GW, 'ls -la /etc/config/ddns') : 'none'}`);
  await openRoute(page, 'dynamic-dns');
  await expect(main(page).locator('.not-installed'), 'not installed after removal').toContainText(
    "Dynamic DNS isn't installed yet."
  );
  proof('PK-DDNS', 'package removed: the not-installed card is back although its configuration stays');
});
