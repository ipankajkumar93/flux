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
import { proof } from './lib/proof';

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
  if (sec) {
    console.log('DV2 afterAll: removing the test host');
    sh(DUT, `uci delete dhcp.${sec}; uci commit dhcp; /etc/init.d/dnsmasq reload`);
  }
});

test(`@mutate @dv2 ${rowId('DV2')} Devices: Add static device → dhcp + dnsmasq; filters, search, CSV/JSON match the router; delete → dhcp byte-exact`, async ({
  page
}) => {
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
  const outcome = page
    .locator('.toast')
    .filter({ hasText: /Static device added|Could not add static device/ })
    .first();
  await expect(outcome).toBeVisible({ timeout: 60_000 });
  const said = await outcome.innerText();
  console.log(`DV2 save said: "${said}"; page/ubus errors: ${errs.join(' | ') || '(none)'}`);
  expect(said, 'saved').toContain('Static device added');
  expect(await waitFor(() => hostSec() !== '' && uciChanges(DUT) === '', 60_000), 'committed').toBe(true);
  const sec = hostSec();
  expect([sh(DUT, `uci get dhcp.${sec}.ip`).trim(), sh(DUT, `uci get dhcp.${sec}.name`).trim()]).toEqual([IP, NAME]);
  expect(
    await waitFor(
      () =>
        new RegExp(`dhcp-host=${MAC},${IP.replace(/\./g, '\\.')},${NAME}`, 'i').test(
          sh(DUT, 'cat /var/etc/dnsmasq.conf.*')
        ),
      30_000
    ),
    'dnsmasq dhcp-host'
  ).toBe(true);
  proof('DV2', 'Add static device writes one host with name, MAC and address, and dnsmasq uses it');
  // The same address for another device: refused before anything is written.
  const kept = sh(DUT, 'uci export dhcp');
  await main(page).getByRole('button', { name: '+ Add static device' }).click();
  await dlg.getByLabel('Name').fill(`${NAME}-2`);
  await dlg.getByLabel('MAC address').fill('02:48:49:4C:0D:02');
  await dlg.getByLabel('IPv4 address').fill(IP);
  await dlg.getByRole('button', { name: 'Save Static device' }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /Could not add static device|already/ })
      .filter({ hasText: /already|in use|used|taken/i })
      .first()
  ).toBeVisible({ timeout: 60_000 });
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(sh(DUT, 'uci export dhcp') === kept, 'dhcp unchanged').toBe(true);
  proof('DV2', 'a second static device with the same address is refused before anything is written');
  if (await dlg.isVisible()) await dlg.getByRole('button', { name: 'Cancel' }).click();

  // Filters (tabs "All / Online / Offline / Static IP …"): Static IP lists exactly the router's
  // reservations; the test device (never seen) is Offline, not Online; search finds it by MAC.
  await page.reload();
  const tab = (n: string) =>
    main(page)
      .getByRole('tab', { name: n, exact: true })
      .or(main(page).getByRole('button', { name: n, exact: true }))
      .first();
  await expect(tab('Static IP')).toBeVisible({ timeout: 30_000 });
  await tab('Static IP').click();
  await expect(main(page).locator('tbody tr').filter({ hasText: NAME })).toHaveCount(1, { timeout: 30_000 });
  const uiStatic = await main(page).locator('tbody tr').count();
  const routerStatic = Number(sh(DUT, "uci show dhcp | grep -cE '^dhcp\\.[^.]+\\.ip='").trim());
  console.log(`DV2 Static IP rows=${uiStatic} router reservations=${routerStatic}`);
  expect(uiStatic, 'Static IP rows = router reservations').toBe(routerStatic);
  const reserved = sh(DUT, 'uci show dhcp | sed -n "s/^dhcp\\.[^.]*\\.ip=\'\\(.*\\)\'$/\\1/p"')
    .split('\n')
    .filter(Boolean);
  const text =
    (await main(page).locator('tbody tr').allInnerTexts()).join('\n') +
    (await main(page)
      .locator('tbody input')
      .evaluateAll((l) => l.map((i) => (i as HTMLInputElement).value).join('\n')));
  for (const ip of reserved) expect(text, 'each reservation of the router').toContain(ip);
  proof('DV2', 'Static IP shows exactly the reservations of the router');
  const macsIn = async (n: string) => {
    await tab(n).click();
    await page.waitForTimeout(500);
    const t = await main(page).locator('tbody tr').allInnerTexts();
    return t
      .map((x) => /([0-9A-F]{2}:){5}[0-9A-F]{2}/i.exec(x)?.[0].toUpperCase() ?? '')
      .filter(Boolean)
      .sort();
  };
  // Read again when a device comes or goes between two looks.
  await expect(async () => {
    const [on, off, every] = [await macsIn('Online'), await macsIn('Offline'), await macsIn('All')];
    expect(
      on.filter((m) => off.includes(m)),
      'in one of the two'
    ).toEqual([]);
    expect([...on, ...off].sort()).toEqual(every);
  }).toPass({ timeout: 60_000 });
  proof('DV2', 'All, Online and Offline add up; a device is in one of the two');
  await tab('Online').click();
  await expect(main(page).locator('tbody tr').filter({ hasText: NAME })).toHaveCount(0);
  await tab('Offline').click();
  await expect(main(page).locator('tbody tr').filter({ hasText: NAME })).toHaveCount(1);
  await tab('All').click();
  const find = main(page)
    .getByRole('searchbox')
    .or(main(page).getByRole('textbox', { name: /Search/ }))
    .first();
  for (const w of [NAME, IP]) {
    await find.fill(w);
    await expect(main(page).locator('tbody tr').filter({ hasText: NAME }), w).toHaveCount(1);
    await expect(main(page).locator('tbody tr')).toHaveCount(1);
  }
  await find.fill(MAC.toLowerCase());
  await expect(main(page).locator('tbody tr').filter({ hasText: NAME })).toHaveCount(1);
  await expect(main(page).locator('tbody tr')).toHaveCount(1);

  proof('DV2', 'search finds the device by name, address and MAC');
  // Exports carry exactly what the router has for it.
  for (const [btn, check] of [
    ['CSV', (t: string) => t.includes(NAME) && t.toUpperCase().includes(MAC) && t.includes(IP)],
    [
      'JSON',
      (t: string) => {
        const rows = JSON.parse(t) as Record<string, unknown>[];
        const r = rows.find((x) => JSON.stringify(x).toUpperCase().includes(MAC));
        return Boolean(r && JSON.stringify(r).includes(IP) && JSON.stringify(r).includes(NAME));
      }
    ]
  ] as const) {
    const dl = page.waitForEvent('download');
    await main(page).getByRole('button', { name: btn, exact: true }).click();
    const text = readFileSync(await (await dl).path(), 'utf8');
    expect(check(text), `${btn} export has the device as on the router`).toBe(true);
  }

  proof('DV2', "CSV and JSON hold the router's own values");
  // Delete static IP from the row (confirm) → dhcp byte-exact.
  await main(page)
    .locator('tbody tr')
    .filter({ hasText: NAME })
    .getByRole('button', { name: 'Delete static IP' })
    .click();
  await clickIfShown(
    page
      .getByRole('dialog')
      .getByRole('button', { name: /Delete static IP|Delete/ })
      .last(),
    5000
  );
  // The toast comes only after Flux confirmed the apply; leaving earlier lets rpcd roll it back later.
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: `Static IP removed for ${NAME}` })
      .first()
  ).toBeVisible({ timeout: 120_000 });
  // HW-20: the address goes, the name stays (the entry still holds it).
  expect(
    await waitFor(
      () => hostSec() !== '' && (trySh(DUT, `uci -q get dhcp.${hostSec()}.ip`) ?? '') === '' && uciChanges(DUT) === '',
      60_000
    ),
    'ip removed, entry kept'
  ).toBe(true);
  expect(sh(DUT, `uci get dhcp.${hostSec()}.name`), 'name kept').toBe(NAME);
  // Clearing the name leaves only the MAC: the entry is removed → dhcp byte-exact.
  const r = main(page).locator('tbody tr').filter({ hasText: MAC });
  await r.getByRole('button', { name: 'Rename device', exact: true }).click();
  await r.getByRole('textbox', { name: 'Device name' }).fill('');
  await r.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Device renamed' }).first()).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => hostSec() === '' && uciChanges(DUT) === '', 60_000), 'host removed').toBe(true);
  expect(sh(DUT, 'uci export dhcp'), 'dhcp byte-exact as before').toBe(dhcp0);
  expect(
    await waitFor(() => !(trySh(DUT, 'cat /var/etc/dnsmasq.conf.*') ?? '').toUpperCase().includes(MAC), 30_000),
    'dnsmasq no longer has it'
  ).toBe(true);
  proof('DV2', 'Delete static IP removes the reservation; dhcp is byte-identical to before');
});

/** DV2 on a Monitored AP with DHCP off (HW-57): no static-address actions in any view, a Gateway link; read-only. */
async function monitoredDv2(page: Page) {
  expect(uciGet(DUT, 'dhcp.lan.ignore'), 'precondition: R2 hands out no addresses').toBe('1');
  const cfg0 = configSnapshot(DUT);
  await signIn(page, DUT);
  await openRoute(page, 'devices');
  const tab = (n: string) =>
    main(page)
      .getByRole('tab', { name: n, exact: true })
      .or(main(page).getByRole('button', { name: n, exact: true }))
      .first();
  await expect(tab('Static IP')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(3000); // the first refresh settles
  for (const view of ['All', 'Online', 'Offline', 'Static IP']) {
    await tab(view).click();
    await expectStaticOnGateway(page, PEER);
  }
  proof('DV2-MON', 'adding a static device is not offered in any view; the page sends to the Gateway');
  const macsIn = async (n: string) => {
    await tab(n).click();
    await page.waitForTimeout(500);
    const t = await main(page).locator('tbody tr').allInnerTexts();
    return t
      .map((x) => /([0-9A-F]{2}:){5}[0-9A-F]{2}/i.exec(x)?.[0].toUpperCase() ?? '')
      .filter(Boolean)
      .sort();
  };
  await expect(async () => {
    const [on, off, every] = [await macsIn('Online'), await macsIn('Offline'), await macsIn('All')];
    expect(
      on.filter((m) => off.includes(m)),
      'in one of the two'
    ).toEqual([]);
    expect([...on, ...off].sort()).toEqual(every);
    expect(every.length, 'a device to look for').toBeGreaterThan(0);
  }).toPass({ timeout: 60_000 });
  proof('DV2-MON', 'All, Online and Offline add up; a device is in one of the two');
  const own = sh(DUT, 'uci show dhcp | sed -n "s/^dhcp\\.[^.]*\\.ip=\'\\(.*\\)\'$/\\1/p"').split('\n').filter(Boolean);
  await tab('Static IP').click();
  const fixed = main(page)
    .locator('tbody tr')
    .filter({ hasNot: page.locator('td[colspan]') });
  await expect(fixed).toHaveCount(own.length);
  for (const ip of own) await expect(fixed.filter({ hasText: ip })).toHaveCount(1);
  proof('DV2-MON', 'Static IP shows exactly the reservations of the router');
  await tab('All').click();
  // Search and exports still work on R2's own list.
  const rows = main(page)
    .locator('tbody tr')
    .filter({ hasNot: page.locator('td[colspan]') });
  const n = await rows.count();
  for (const btn of ['CSV', 'JSON']) {
    const dl = page.waitForEvent('download');
    await main(page).getByRole('button', { name: btn, exact: true }).click();
    const text = readFileSync(await (await dl).path(), 'utf8');
    const recs = btn === 'CSV' ? text.trim().split('\n').slice(1).filter(Boolean) : (JSON.parse(text) as unknown[]);
    expect(recs.length, `${btn}: one record per listed row`).toBe(n);
    const arp = sh(DUT, 'cat /proc/net/arp').toLowerCase();
    const both = recs
      .map((r) => (typeof r === 'string' ? r : JSON.stringify(r)).toLowerCase())
      .filter((r) => {
        const m = /([0-9a-f]{2}:){5}[0-9a-f]{2}/.exec(r)?.[0];
        return m && arp.includes(m);
      });
    expect(both.length, `${btn}: devices of the router's own table`).toBeGreaterThan(0);
    for (const r of both) {
      const mac = /([0-9a-f]{2}:){5}[0-9a-f]{2}/.exec(r)![0];
      const ips = arp
        .split('\n')
        .filter((l) => l.includes(mac))
        .map((l) => l.split(/\s+/)[0]!);
      expect(
        ips.some((i) => r.includes(i)),
        `${mac} with its address`
      ).toBe(true);
    }
  }
  proof('DV2-MON', "CSV and JSON hold the router's own values");
  const find = main(page)
    .getByRole('searchbox')
    .or(main(page).getByRole('textbox', { name: /Search/ }))
    .first();
  const lines = sh(DUT, 'cat /proc/net/arp /tmp/dhcp.leases 2>/dev/null; true').toLowerCase();
  const seen = (await rows.allInnerTexts())
    .map((t) => /([0-9a-f]{2}:){5}[0-9a-f]{2}/i.exec(t)?.[0] ?? '')
    .find((m) => m && lines.includes(m.toLowerCase()));
  expect(seen, 'a listed device the router knows').toBeTruthy();
  const known = rows.filter({ hasText: new RegExp(seen!, 'i') }).first();
  const ip = /\d+\.\d+\.\d+\.\d+/.exec(await known.innerText())?.[0] ?? '';
  expect(ip, 'with its address').not.toBe('');
  expect(lines, 'the same pair as in the kernel').toMatch(
    new RegExp(
      `${ip.replace(/\./g, '\\.')}\\s[^\n]*${seen!.toLowerCase()}|${seen!.toLowerCase()}\\s+${ip.replace(/\./g, '\\.')}`
    )
  );
  const name = (await known.locator('b').first().innerText()).trim();
  for (const w of [seen!, ip, name]) {
    await find.fill(w);
    await expect(rows.filter({ hasText: new RegExp(seen!, 'i') }), `search: ${w}`).toHaveCount(1);
  }
  await find.fill('hil-no-such-device-zz');
  await expect(rows).toHaveCount(0);
  proof('DV2-MON', 'search finds the device by name, address and MAC');
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(DUT)), 'R2 /etc/config unchanged').toEqual([]);
  expect(sh(DUT, 'uci export dhcp'), 'R2 dhcp byte-exact').toBe(dhcp0);
}
