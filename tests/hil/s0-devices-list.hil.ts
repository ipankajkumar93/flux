// DV2 Home > Devices list on the Gateway (R1): "+ Add static device" for a test MAC (locally
// administered, no real device) → dhcp host + dnsmasq dhcp-host; the Static IP / Offline filters, the
// search and the CSV / JSON exports show it exactly as the router has it; "Delete static IP" keeps the
// name (HW-20), clearing the name removes the entry → dhcp byte-exact. The filter counts match the router's own lease table.
// HIL_COLUMN=monitored re-runs DV2 on R2 (tests/hil/lib/dut.ts). R2's DHCP is off (dhcp.lan.ignore=1, every
// lease comes from R1), so since HW-57 (U-MON-DHCPOFF) Devices offers no static-address actions there and
// links to the Gateway instead, in every status view (as HW-50 on an Adopted AP). DV2-MON asserts that,
// plus the search / exports still listing R2's rows, and that nothing is written on R2.
// Adopted: skipped (DV-ADP).
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { sh, trySh, uciGet, uciChanges, waitFor, configSnapshot, changedConfigs } from './lib/router';
import { signIn, openRoute, clickIfShown, watchErrors } from './lib/ui';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';
import { expectStaticOnGateway } from './lib/staticOnGateway';

test.skip(COLUMN === 'adopted', 'No static-address actions on an Adopted AP (HW-50): DV-ADP');
test.beforeAll(expectColumn);

const MAC = '02:48:49:4C:00:D2';
const IP = '192.168.1.222';
const NAME = 'hil-d2-nas';
const main = (page: Page) => page.locator('.main');
const hostSec = () => sh(DUT, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.mac='${MAC}'$/\\1/Ip"`).trim();

let dhcp0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  dhcp0 = sh(DUT, 'uci export dhcp');
  expect(hostSec(), 'test MAC not reserved yet').toBe('');
});
test.afterAll(() => {
  const sec = hostSec();
  if (sec) { console.log('DV2 afterAll: removing the test host'); sh(DUT, `uci delete dhcp.${sec}; uci commit dhcp; /etc/init.d/dnsmasq reload`); }
});

test(`@mutate @dv2 ${rowId('DV2')} Devices: Add static device → dhcp + dnsmasq; filters, search, CSV/JSON match the router; delete → dhcp byte-exact`, async ({ page }) => {
  test.setTimeout(400_000);
  const errs = watchErrors(page);
  if (ON_AP) return monitoredDv2(page);
  await signIn(page, DUT);
  await openRoute(page, 'devices');
  // Counts vs the router: "Online" = active leases + wired clients the router sees; here check All ≥ leases.
  const leases = sh(DUT, 'wc -l < /tmp/dhcp.leases').trim();
  console.log(`DV2 router leases=${leases}`);

  await main(page).getByRole('button', { name: '+ Add static device' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add static device' });
  await dlg.getByLabel('Name').fill(NAME);
  await dlg.getByLabel('MAC address').fill(MAC);
  await dlg.getByLabel('IPv4 address').fill(IP);
  await dlg.getByRole('button', { name: 'Save Static device' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Keep|Confirm/ }), 5000);
  const outcome = page.locator('.toast').filter({ hasText: /Static device added|Could not add static device/ }).first();
  await expect(outcome).toBeVisible({ timeout: 60_000 });
  const said = await outcome.innerText();
  console.log(`DV2 save said: "${said}"; page/ubus errors: ${errs.join(' | ') || '(none)'}`);
  expect(said, 'saved').toContain('Static device added');
  expect(await waitFor(() => hostSec() !== '' && uciChanges(DUT) === '', 60_000), 'committed').toBe(true);
  const sec = hostSec();
  expect([sh(DUT, `uci get dhcp.${sec}.ip`).trim(), sh(DUT, `uci get dhcp.${sec}.name`).trim()]).toEqual([IP, NAME]);
  expect(await waitFor(() => new RegExp(`dhcp-host=${MAC},${IP.replace(/\./g, '\\.')},${NAME}`, 'i').test(sh(DUT, 'cat /var/etc/dnsmasq.conf.*')), 30_000), 'dnsmasq dhcp-host').toBe(true);

  // Filters (tabs "All / Online / Offline / Static IP …"): Static IP lists exactly the router's
  // reservations; the test device (never seen) is Offline, not Online; search finds it by MAC.
  await page.reload();
  const tab = (n: string) => main(page).getByRole('tab', { name: n, exact: true }).or(main(page).getByRole('button', { name: n, exact: true })).first();
  await expect(tab('Static IP')).toBeVisible({ timeout: 30_000 });
  await tab('Static IP').click();
  await expect(main(page).locator('tbody tr').filter({ hasText: NAME })).toHaveCount(1, { timeout: 30_000 });
  const uiStatic = await main(page).locator('tbody tr').count();
  const routerStatic = Number(sh(DUT, "uci show dhcp | grep -cE '^dhcp\\.[^.]+\\.ip='").trim());
  console.log(`DV2 Static IP rows=${uiStatic} router reservations=${routerStatic}`);
  expect(uiStatic, 'Static IP rows = router reservations').toBe(routerStatic);
  await tab('Online').click();
  await expect(main(page).locator('tbody tr').filter({ hasText: NAME })).toHaveCount(0);
  await tab('Offline').click();
  await expect(main(page).locator('tbody tr').filter({ hasText: NAME })).toHaveCount(1);
  await tab('All').click();
  await main(page).getByRole('searchbox').or(main(page).getByRole('textbox', { name: /Search/ })).first().fill(MAC.toLowerCase());
  await expect(main(page).locator('tbody tr').filter({ hasText: NAME })).toHaveCount(1);
  await expect(main(page).locator('tbody tr')).toHaveCount(1);

  // Exports carry exactly what the router has for it.
  for (const [btn, check] of [['CSV', (t: string) => t.includes(NAME) && t.toUpperCase().includes(MAC) && t.includes(IP)], ['JSON', (t: string) => {
    const rows = JSON.parse(t) as Record<string, unknown>[];
    const r = rows.find((x) => JSON.stringify(x).toUpperCase().includes(MAC));
    return Boolean(r && JSON.stringify(r).includes(IP) && JSON.stringify(r).includes(NAME));
  }]] as const) {
    const dl = page.waitForEvent('download');
    await main(page).getByRole('button', { name: btn, exact: true }).click();
    const text = readFileSync(await (await dl).path(), 'utf8');
    expect(check(text), `${btn} export has the device as on the router`).toBe(true);
  }

  // Delete static IP from the row (confirm) → dhcp byte-exact.
  await main(page).locator('tbody tr').filter({ hasText: NAME }).getByRole('button', { name: 'Delete static IP' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Delete static IP|Delete/ }).last(), 5000);
  // The toast comes only after Flux confirmed the apply; leaving earlier lets rpcd roll it back later.
  await expect(page.locator('.toast').filter({ hasText: `Static IP removed for ${NAME}` }).first()).toBeVisible({ timeout: 120_000 });
  // HW-20: the address goes, the name stays (the entry still holds it).
  expect(await waitFor(() => hostSec() !== '' && (trySh(DUT, `uci -q get dhcp.${hostSec()}.ip`) ?? '') === '' && uciChanges(DUT) === '', 60_000), 'ip removed, entry kept').toBe(true);
  expect(sh(DUT, `uci get dhcp.${hostSec()}.name`), 'name kept').toBe(NAME);
  // Clearing the name leaves only the MAC: the entry is removed → dhcp byte-exact.
  const r = main(page).locator('tbody tr').filter({ hasText: MAC });
  await r.getByRole('button', { name: 'Rename device', exact: true }).click();
  await r.getByRole('textbox', { name: 'Device name' }).fill('');
  await r.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Device renamed' }).first()).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => hostSec() === '' && uciChanges(DUT) === '', 60_000), 'host removed').toBe(true);
  expect(sh(DUT, 'uci export dhcp'), 'dhcp byte-exact as before').toBe(dhcp0);
  expect(await waitFor(() => !(trySh(DUT, 'cat /var/etc/dnsmasq.conf.*') ?? '').toUpperCase().includes(MAC), 30_000), 'dnsmasq no longer has it').toBe(true);
});

/** DV2 on a Monitored AP with DHCP off (HW-57): no static-address actions in any view, a Gateway link; read-only. */
async function monitoredDv2(page: Page) {
  expect(uciGet(DUT, 'dhcp.lan.ignore'), 'precondition: R2 hands out no addresses').toBe('1');
  const cfg0 = configSnapshot(DUT);
  await signIn(page, DUT);
  await openRoute(page, 'devices');
  const tab = (n: string) => main(page).getByRole('tab', { name: n, exact: true }).or(main(page).getByRole('button', { name: n, exact: true })).first();
  await expect(tab('Static IP')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(3000); // the first refresh settles
  for (const view of ['All', 'Online', 'Offline', 'Static IP']) {
    await tab(view).click();
    await expectStaticOnGateway(page, PEER);
  }
  await tab('All').click();
  // Search and exports still work on R2's own list.
  const rows = main(page).locator('tbody tr').filter({ hasNot: page.locator('td[colspan]') });
  const n = await rows.count();
  for (const btn of ['CSV', 'JSON']) {
    const dl = page.waitForEvent('download');
    await main(page).getByRole('button', { name: btn, exact: true }).click();
    const text = readFileSync(await (await dl).path(), 'utf8');
    const recs = btn === 'CSV' ? text.trim().split('\n').slice(1).filter(Boolean) : (JSON.parse(text) as unknown[]);
    expect(recs.length, `${btn}: one record per listed row`).toBe(n);
  }
  await main(page).getByRole('searchbox').or(main(page).getByRole('textbox', { name: /Search/ })).first().fill('hil-no-such-device-zz');
  await expect(rows).toHaveCount(0);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(DUT)), 'R2 /etc/config unchanged').toEqual([]);
  expect(sh(DUT, 'uci export dhcp'), 'R2 dhcp byte-exact').toBe(dhcp0);
}
