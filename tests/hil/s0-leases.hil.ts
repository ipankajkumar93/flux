// Local Network > Active Leases on the Gateway (R1). A real client (R2's 2.4 GHz radio, held) takes a
// lease from R1. Then:
//  - Search DHCP leases by part of its MAC → only that lease; a query nothing matches → the empty text.
//  - Make static → `config host` with the MAC (upper case) + the leased IP in UCI, applied with the
//    verified confirm (nothing staged), and dnsmasq runs `dhcp-host=<mac>,<ip>`.
// dhcp byte-exact at the end.
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { probeWifiHeld, cleanupProbe } from './lib/wifiClient';
import { DUT, ON_AP, COLUMN, rowId } from './lib/dut';
import { proof } from './lib/proof';

const MAC = '02:48:11:00:00:08';
const main = (page: Page) => page.locator('.main');
const leaseIp = () => (trySh(GW, `awk 'tolower($2)=="${MAC}"{print $3}' /tmp/dhcp.leases`) ?? '').trim();
const dnsmasqHost = () => trySh(GW, `grep -ih '^dhcp-host=.*${MAC}' /var/etc/dnsmasq.conf.*`) ?? '';
let dhcp0 = '';
test.beforeAll(() => {
  expect(uciChanges(GW), 'start clean').toBe('');
  dhcp0 = sh(GW, 'uci export dhcp');
});
test.afterAll(() => {
  cleanupProbe(AP);
  if (sh(GW, 'uci export dhcp') !== dhcp0) {
    console.log('LS1 afterAll: restoring dhcp');
    sh(GW, `uci import dhcp <<'EOF'\n${dhcp0}\nEOF\nuci commit dhcp; /etc/init.d/dnsmasq reload; true`);
  }
});

test('@mutate @ls1 LS1 Active Leases: search + Make static → dhcp host + dnsmasq dhcp-host; byte-exact', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row; the Monitored AP has LS1-MON');
  test.setTimeout(600_000);
  const held = probeWifiHeld(
    AP,
    'phy0',
    uciGet(GW, 'wireless.default_radio0.ssid'),
    uciGet(GW, 'wireless.default_radio0.key'),
    150,
    MAC
  );
  let ip = '';
  expect(await waitFor(() => !!(ip = leaseIp()), 90_000, 3000), 'the client has a lease from R1').toBe(true);

  await signIn(page, GW);
  await openRoute(page, 'local-network');
  await main(page)
    .getByRole('tab', { name: /^Active Leases \(\s*\d+\s*\)$/ })
    .or(main(page).getByRole('button', { name: /^Active Leases \(\s*\d+\s*\)$/ }))
    .first()
    .click();
  const search = main(page)
    .getByRole('searchbox', { name: 'Search DHCP leases' })
    .or(main(page).getByLabel('Search DHCP leases'))
    .first();
  const rows = main(page)
    .locator('.tbl-desktop tbody tr, table tbody tr')
    .filter({ has: page.getByRole('button', { name: 'Make static' }) });
  await expect(async () => {
    await search.fill(MAC.slice(-8));
    await expect(rows).toHaveCount(1, { timeout: 3000 });
  }).toPass({ timeout: 60_000 });
  await expect(rows.first()).toContainText(ip);
  expect(sh(GW, `grep -i '${MAC}' /tmp/dhcp.leases`), 'lease file').toContain(ip);
  await search.fill('');
  await expect(rows).toHaveCount(Number(sh(GW, 'grep -c . /tmp/dhcp.leases')), { timeout: 30_000 });
  for (const l of sh(GW, 'cat /tmp/dhcp.leases').split('\n')) await expect(main(page)).toContainText(l.split(' ')[2]!);
  proof('LS1', "the list is the router's lease file");
  await search.fill(ip);
  await expect(rows).toHaveCount(1);
  await search.fill(MAC.slice(-8));
  await expect(rows).toHaveCount(1);
  await search.fill('zz-no-such-lease');
  await expect(rows).toHaveCount(0);
  await expect(main(page)).toContainText('No matching DHCP leases.');
  proof('LS1', 'the search finds a device by part of its MAC, IP or name, and says when nothing fits');
  await search.fill(MAC.slice(-8));

  await rows.first().getByRole('button', { name: 'Make static' }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: `Fixed IP ${ip} saved` })
      .first()
  ).toBeVisible({ timeout: 90_000 });
  expect(await waitFor(() => uciChanges(GW) === '', 60_000), 'nothing staged').toBe(true);
  const host = sh(GW, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.mac='${MAC.toUpperCase()}'$/\\1/p"`).trim();
  expect(host, 'a dhcp host for the MAC').not.toBe('');
  expect(uciGet(GW, `dhcp.${host}.ip`), 'reserved = leased IP').toBe(ip);
  expect(await waitFor(() => dnsmasqHost().includes(ip), 30_000), `dnsmasq runs it: ${dnsmasqHost()}`).toBe(true);
  proof('LS1', 'Make static writes the reservation and dnsmasq has it');
  console.log(`LS1 ${MAC} → ${ip}; dnsmasq: ${dnsmasqHost().trim()}`);

  cleanupProbe(AP);
  await held.catch(() => undefined);
  sh(GW, `uci import dhcp <<'EOF'\n${dhcp0}\nEOF\nuci commit dhcp; /etc/init.d/dnsmasq reload`);
  expect(await waitFor(() => !dnsmasqHost(), 30_000), 'dnsmasq without it again').toBe(true);
  expect(sh(GW, 'uci export dhcp'), 'dhcp byte-exact').toBe(dhcp0);
  proof('LS1', 'dhcp is byte for byte as before');
});

// LS1-MON (Monitored AP, DHCP off): R2's own Active Leases = R2's /tmp/dhcp.leases (whatever R2 still holds,
// e.g. guest/IoT leases); Search filters it; no "Make static" there (HW-57: static addresses are set on the
// Gateway). Read-only: R2's dhcp byte-exact, nothing staged.
test(`@ls1 ${rowId('LS1')} AP Active Leases: rows = R2's lease file, Search filters, no Make static (HW-57)`, async ({
  page
}) => {
  test.skip(COLUMN !== 'monitored', 'Monitored AP row');
  const dhcpAp0 = sh(DUT, 'uci export dhcp');
  const leases = (trySh(DUT, 'cat /tmp/dhcp.leases') ?? '')
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((f) => f.length >= 3 && /^[0-9a-f:]{17}$/i.test(f[1]!));
  test.skip(!leases.length, 'R2 holds no lease, so the page has no lease table to search');
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await main(page)
    .getByRole('tab', { name: /^Active Leases \(\s*\d+\s*\)$/ })
    .or(main(page).getByRole('button', { name: /^Active Leases \(\s*\d+\s*\)$/ }))
    .first()
    .click();
  const search = main(page)
    .getByRole('searchbox', { name: 'Search DHCP leases' })
    .or(main(page).getByLabel('Search DHCP leases'))
    .first();
  const rows = main(page)
    .locator('.tbl-desktop tbody tr, table tbody tr')
    .filter({ hasText: /\d+\.\d+\.\d+\.\d+/ });
  await expect(rows, 'one row per lease R2 holds').toHaveCount(leases.length, { timeout: 30_000 });
  proof('LS1-MON', "the list is the access point's own lease file");
  const [, mac, ip] = leases[0]!;
  await search.fill(mac!.slice(-8));
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(ip!);
  await search.fill('zz-no-such-lease');
  await expect(rows).toHaveCount(0);
  await expect(main(page)).toContainText('No matching DHCP leases.');
  proof('LS1-MON', 'the search finds a device and says when nothing fits');
  await search.fill('');
  await expect(
    main(page).getByRole('button', { name: 'Make static' }),
    'no Make static on a DHCP-off Monitored AP'
  ).toHaveCount(0);
  await expect(main(page)).toContainText('Static addresses are set on the Gateway');
  proof('LS1-MON', 'no Make static; the button leads to the Gateway');
  console.log(`${rowId('LS1')} R2 leases ${leases.length}; searched ${mac} → ${ip}`);
  expect(sh(DUT, 'uci export dhcp'), 'R2 dhcp byte-exact').toBe(dhcpAp0);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  proof('LS1-MON', 'nothing is written');
});
