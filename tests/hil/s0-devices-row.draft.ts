// Devices on the Gateway (R1), the laptop's own row (wired, 192.168.1.132): connection and AP filters,
// Rename (dhcp host name), Reserve its address, edit the Static IP field, Wake-on-LAN (counted leaving
// br-lan by a temporary nft netdev egress counter on R1), Delete static IP (keeps the name, HW-20), then
// clearing the name removes the entry. dhcp is byte-exact.
// HIL_COLUMN=monitored re-runs DV3 on R2 (tests/hil/lib/dut.ts) with a different device: the laptop is
// wired to R1 (laptop - R1 lan1, R1 lan2 - R2 lan1), and R2 as an agent hides wired clients behind its
// uplink to the Gateway (fleet.ts "strictly isolate visibility"), so its row is not on R2. The device is
// instead a Wi-Fi client held on R2's own 2.4 GHz SSID (R1's phy0 as the phone, fixed MAC). On R2:
//  - filters: the client is under Wireless, not Wired; no "AP / Node" bar (an agent lists no beacons);
//  - Rename → R2 dhcp host (mac + name; the name is still R2's own label for the device);
//  - HW-57 (U-MON-DHCPOFF): R2's DHCP is off, so the row and the drawer show the Gateway link instead of
//    Reserve / Static IP / Delete static IP (as HW-50 on an Adopted AP);
//  - Wake-on-LAN: one 0x0842 frame leaves R2's br-lan; clearing the name removes the host → R2 dhcp
//    byte-exact; the client's lease came from R1.
// Adopted: skipped (DV-ADP).
import { test, expect, type Page } from '@playwright/test';
import { sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, toasts } from './lib/ui';
import { probeWifiHeld, cleanupProbe, type WifiProbe } from './lib/wifiClient';
import { expectStaticOnGateway } from './lib/staticOnGateway';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.skip(COLUMN === 'adopted', 'No static-address actions on an Adopted AP (HW-50): DV-ADP');
test.beforeAll(expectColumn);

const MAC = ON_AP ? '02:48:11:00:00:D3' : '80:CA:52:FD:54:6B';
const LAPIP = '192.168.1.132';
const NAME = 'hil-dv3-lap';
const main = (page: Page) => page.locator('.main');
const row = (page: Page) => main(page).locator('tbody tr').filter({ hasText: MAC });
const hostSec = () =>
  sh(DUT, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.mac='${MAC}'$/\\1/${ON_AP ? 'Ip' : 'p'}"`).trim();
const dh = () => sh(DUT, 'grep -i "^dhcp-host=" /var/etc/dnsmasq.conf.* | grep -i "' + MAC + '"; true');
const toast = (page: Page, re: RegExp) =>
  expect.poll(() => toasts(page), { timeout: 60_000 }).toContainEqual(expect.stringMatching(re));
/** Stations (upper case) on the router's AP vifs. */
const stations = (ip: string) =>
  sh(
    ip,
    `for i in $(iw dev | awk '/Interface/{i=$2} /type AP/{print i}'); do iw dev $i station dump | awk '/^Station/{print toupper($2)}'; done; true`
  )
    .split('\n')
    .filter(Boolean);

let dhcp0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  dhcp0 = sh(DUT, 'uci export dhcp');
  expect(hostSec(), 'test device has no host entry yet').toBe('');
});
test.afterAll(() => {
  if (ON_AP) cleanupProbe(PEER);
  if ((trySh(DUT, 'nft list tables') ?? '').includes('hilwol')) sh(DUT, 'nft delete table netdev hilwol');
  if (sh(DUT, 'uci export dhcp') !== dhcp0) {
    console.log('DV3 afterAll: restoring dhcp');
    sh(DUT, `uci import dhcp <<'EOF'\n${dhcp0}\nEOF\nuci commit dhcp; /etc/init.d/dnsmasq reload; true`);
  }
});

test(`@mutate @dv3 ${rowId('DV3')} Devices row: filters, Rename, Reserve, Static IP edit, Wake-on-LAN, Delete static IP`, async ({
  page
}) => {
  test.setTimeout(600_000);
  // Monitored AP: hold a Wi-Fi client on R2's own 2.4 GHz SSID for the whole row (online until the end;
  // only R2 runs that SSID, and the station dump proves where it joined).
  const held = ON_AP
    ? probeWifiHeld(
        PEER,
        'phy0',
        uciGet(DUT, 'wireless.default_radio0.ssid'),
        uciGet(DUT, 'wireless.default_radio0.key'),
        400,
        MAC.toLowerCase()
      )
    : null;
  if (held)
    expect(await waitFor(() => stations(DUT).includes(MAC), 90_000, 3000), 'the held client is a station on R2').toBe(
      true
    );
  await signIn(page, DUT);
  await openRoute(page, 'devices');
  if (ON_AP) {
    await expect(async () => {
      await main(page).getByRole('button', { name: 'Refresh' }).first().click();
      await expect(row(page)).toHaveCount(1, { timeout: 5000 });
    }).toPass({ timeout: 60_000 });
  } else await expect(row(page)).toHaveCount(1, { timeout: 30_000 });

  // Filters (multi-select pills; each is pressed, checked, pressed again): pill count = rows shown.
  const devRows = () =>
    main(page)
      .locator('tbody tr')
      .filter({ hasText: /([0-9A-F]{2}:){5}[0-9A-F]{2}/ });
  const total = await devRows().count();
  const pills: (readonly [string, RegExp, number])[] = ON_AP
    ? [
        ['Filter by connection', /^Wired \d+$/, 0],
        ['Filter by connection', /^Wireless \d+$/, 1]
      ]
    : [
        ['Filter by connection', /^Wired \d+$/, 1],
        ['Filter by connection', /^Wireless \d+$/, 0],
        ['Filter by AP / Node', /^Gateway \(OpenWrt\) \d+$/, 1]
      ];
  for (const [group, re, device] of pills) {
    const b = main(page).getByRole('group', { name: group }).getByRole('button', { name: re });
    const n = Number((await b.innerText()).match(/(\d+)\s*$/)?.[1]);
    await b.click();
    await expect(b).toHaveAttribute('aria-pressed', 'true');
    await expect(devRows(), `${re}: rows = pill ${n}`).toHaveCount(n);
    await expect(row(page), `${re}: device shown`).toHaveCount(device);
    await b.click();
    await expect(b).toHaveAttribute('aria-pressed', 'false');
    await expect(devRows(), 'all rows back').toHaveCount(total);
  }
  const allPills: (readonly [string, RegExp])[] = ON_AP
    ? [['Filter by connection', /^All \d+$/]]
    : [
        ['Filter by connection', /^All \d+$/],
        ['Filter by AP / Node', /^All APs \d+$/]
      ];
  for (const [group, name] of allPills) {
    const all = main(page).getByRole('group', { name: group }).getByRole('button', { name });
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(Number((await all.innerText()).match(/(\d+)\s*$/)?.[1]), `${name} pill = all rows`).toBe(total);
  }
  // An agent reads no other node (fleet.ts), so the AP / Node bar is not shown on a Monitored AP.
  if (ON_AP)
    await expect(main(page).getByRole('group', { name: 'Filter by AP / Node' }), 'no AP / Node bar on R2').toHaveCount(
      0
    );

  if (ON_AP) proof('DV3-MON', 'the filter pills count the rows they show; there is no AP / Node bar');
  else
    proof(
      'DV3',
      'the filter pills count the rows they show; the laptop is under Wired and the Gateway, not under Wireless'
    );
  // Rename → a dhcp host with the MAC and the name, no address.
  await row(page).getByRole('button', { name: 'Rename device', exact: true }).click();
  await row(page).getByRole('textbox', { name: 'Device name' }).fill(NAME);
  await row(page).getByRole('button', { name: 'Save', exact: true }).click();
  await toast(page, /^Device renamed$/);
  expect(await waitFor(() => hostSec() !== '' && uciChanges(DUT) === '', 60_000), 'host saved').toBe(true);
  const sec = hostSec();
  expect(sh(DUT, `uci get dhcp.${sec}.name`)).toBe(NAME);
  expect(trySh(DUT, `uci -q get dhcp.${sec}.ip`) ?? '', 'no address yet').toBe('');
  await page.reload();
  await expect(row(page)).toContainText(NAME, { timeout: 60_000 });
  proof(rowId('DV3'), 'Rename writes the name to dhcp and the row shows it after a reload');

  if (ON_AP) return monitoredRest(page, sec, held);

  // Reserve the current address → same host section gets ip; dnsmasq has the dhcp-host line.
  await row(page)
    .getByRole('button', { name: `Reserve ${LAPIP}`, exact: true })
    .click();
  await toast(page, new RegExp(`^Static IP ${LAPIP.replace(/\./g, '\\.')} set for ${NAME}$`));
  expect(
    await waitFor(() => (trySh(DUT, `uci -q get dhcp.${sec}.ip`) ?? '') === LAPIP && uciChanges(DUT) === '', 60_000)
  ).toBe(true);
  expect(await waitFor(() => dh().includes(LAPIP) && dh().includes(NAME), 30_000), `dnsmasq: ${dh()}`).toBe(true);

  // Edit the Static IP field → .233, then back (the device never renews in between).
  const field = row(page).getByRole('textbox', { name: `Static IP address for ${NAME}` });
  for (const ip of ['192.168.1.233', LAPIP]) {
    await field.fill(ip);
    await row(page).getByRole('button', { name: 'Save', exact: true }).click();
    await toast(page, new RegExp(`^Static IP ${ip.replace(/\./g, '\\.')} set for ${NAME}$`));
    expect(
      await waitFor(() => (trySh(DUT, `uci -q get dhcp.${sec}.ip`) ?? '') === ip && uciChanges(DUT) === '', 60_000),
      `uci ip ${ip}`
    ).toBe(true);
    expect(await waitFor(() => dh().includes(ip), 30_000), `dnsmasq has ${ip}`).toBe(true);
  }

  proof('DV3', 'Reserve and a new static address are in dhcp and in the running dnsmasq');
  await wakeOneFrame(page);

  // Delete static IP → the host section is gone; dhcp byte-exact.
  await row(page).getByRole('button', { name: 'Delete static IP', exact: true }).click();
  await clickConfirm(page);
  await toast(page, new RegExp(`^Static IP removed for ${NAME}$`));
  // HW-20: only the address goes; the entry keeps the name.
  expect(
    await waitFor(() => (trySh(DUT, `uci -q get dhcp.${sec}.ip`) ?? '') === '' && uciChanges(DUT) === '', 60_000),
    'ip removed'
  ).toBe(true);
  expect(sh(DUT, `uci get dhcp.${sec}.name`), 'name kept').toBe(NAME);
  // Clearing the name leaves nothing but the MAC: the entry is removed.
  await page.reload();
  await expect(row(page)).toHaveCount(1, { timeout: 30_000 });
  await row(page).getByRole('button', { name: 'Rename device', exact: true }).click();
  await row(page).getByRole('textbox', { name: 'Device name' }).fill('');
  await row(page).getByRole('button', { name: 'Save', exact: true }).click();
  await toast(page, /^Device renamed$/);
  expect(await waitFor(() => hostSec() === '' && uciChanges(DUT) === '', 60_000), 'entry removed').toBe(true);
  expect(
    await waitFor(() => !dh().includes(MAC.toLowerCase()) && !dh().includes(MAC), 30_000),
    'dnsmasq entry gone'
  ).toBe(true);
  expect(sh(DUT, 'uci export dhcp'), 'dhcp byte-exact').toBe(dhcp0);
  proof('DV3', 'Delete static IP keeps the name; clearing the name removes the host');
  proof('DV3', 'dhcp is byte-identical to before at the end');
});

/** Wake-on-LAN: exactly one 0x0842 frame (116 B) leaves the router's br-lan (temporary nft netdev counter). */
async function wakeOneFrame(page: Page) {
  sh(
    DUT,
    'nft add table netdev hilwol && nft add chain netdev hilwol eg "{ type filter hook egress device \\"br-lan\\" priority 0; }" && nft add rule netdev hilwol eg ether type 0x0842 counter'
  );
  await row(page).getByRole('button', { name: /Wake/ }).click();
  await toast(page, new RegExp(`^Wake signal sent to ${NAME}$`));
  const wol = sh(
    DUT,
    'nft list chain netdev hilwol eg | sed -n "s/.*counter packets \\([0-9]*\\) bytes \\([0-9]*\\).*/\\1 \\2/p"'
  ).trim();
  console.log(`DV3 WoL frames leaving br-lan: ${wol}`);
  expect(wol, 'one magic packet (116 bytes)').toBe('1 116');
  proof(rowId('DV3'), 'Wake sends exactly one magic packet out of the LAN bridge');
  sh(DUT, 'nft delete table netdev hilwol');
}

/**
 * DV3 on a Monitored AP with DHCP off (HW-57), after Rename: the row and the drawer show the Gateway
 * link instead of Reserve / Static IP / Delete static IP; Wake-on-LAN; clearing the name removes the
 * host → R2 dhcp byte-exact; the client was leased by R1.
 */
async function monitoredRest(page: Page, sec: string, held: Promise<WifiProbe> | null) {
  expect(uciGet(DUT, 'dhcp.lan.ignore'), 'precondition: R2 hands out no addresses').toBe('1');
  await expect(
    row(page).getByRole('link', { name: /Static addresses are set on the Gateway/ }),
    'row: Gateway link'
  ).toHaveCount(1);
  await expectStaticOnGateway(page, PEER);
  // The drawer's Static IP section: the Gateway link, no field.
  await row(page).getByText(NAME, { exact: true }).first().click();
  const drawer = page.getByRole('dialog').first();
  await expect(drawer).toBeVisible();
  await expectStaticOnGateway(page, PEER, drawer);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  expect(trySh(DUT, `uci -q get dhcp.${sec}.ip`) ?? '', 'still no address on R2').toBe('');

  await wakeOneFrame(page);

  await row(page).getByRole('button', { name: 'Rename device', exact: true }).click();
  await row(page).getByRole('textbox', { name: 'Device name' }).fill('');
  await row(page).getByRole('button', { name: 'Save', exact: true }).click();
  await toast(page, /^Device renamed$/);
  expect(await waitFor(() => hostSec() === '' && uciChanges(DUT) === '', 60_000), 'entry removed').toBe(true);
  expect(sh(DUT, 'uci export dhcp'), 'R2 dhcp byte-exact').toBe(dhcp0);
  proof('DV3-MON', 'dhcp is byte-identical to before at the end');
  if (held) {
    const res = await held;
    expect(res.joined, res.detail).toBe(true);
    expect(res.leaseServer, "the client's lease came from R1, not R2").toBe(PEER);
  }
}

async function clickConfirm(page: Page) {
  const dlg = page.getByRole('dialog').filter({ hasText: /static IP/i });
  if (await dlg.isVisible({ timeout: 3000 }).catch(() => false))
    await dlg
      .getByRole('button', { name: /Delete|Remove|Confirm/ })
      .last()
      .click();
}
