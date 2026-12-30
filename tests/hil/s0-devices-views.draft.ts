// Home > Devices views on the Gateway (R1, R2 adopted): a real Wi-Fi client (R2's radio, held joined
// to R1's 2.4 GHz SSID with a fixed MAC) must show up under the 2.4 GHz and Wireless pills and the
// Gateway pill, not under R2's pill; the pill counts equal the stations R1 and R2 report themselves.
// Status views (Online, Offline, Static IP, Parental, Limited, Blocked): Static IP rows = dhcp hosts with
// an address; Parental/Limited/Blocked are empty like the router's config; each view offers
// "+ Add static device" (opened and cancelled; nothing written).
// HIL_COLUMN=monitored re-runs DV5 on R2 (tests/hil/lib/dut.ts): the client is R1's 2.4 GHz radio held on
// R2's own 2.4 GHz SSID (only R2 runs it). An agent reads no other node (fleet.ts), so on R2 the band /
// Wireless pills = R2's own stations only, and there is no "AP / Node" bar. Status views as on the
// Gateway, against R2's own dhcp / firewall. R2 hands out no addresses, so since HW-57 (U-MON-DHCPOFF) each
// view shows the Gateway link and no static-address actions (no Add static device). R2 configs unchanged.
// Adopted: skipped (DV-ADP covers Devices there; no static actions, HW-50).
import { test, expect, type Page } from '@playwright/test';
import { sh, uciGet, uciChanges, waitFor, configSnapshot, changedConfigs } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { probeWifiHeld, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';
import { expectStaticOnGateway } from './lib/staticOnGateway';
import { proof } from './lib/proof';

test.skip(COLUMN === 'adopted', 'Devices on an Adopted AP: DV-ADP (s2-adopted-devices)');
test.beforeAll(expectColumn);

const MAC = '02:48:11:00:00:05';
const main = (page: Page) => page.locator('.main');
const pill = (page: Page, group: string, re: RegExp) =>
  main(page).getByRole('group', { name: group }).getByRole('button', { name: re });
const count = async (page: Page, group: string, re: RegExp) =>
  Number(((await pill(page, group, re).innerText()).match(/(\d+)\s*$/) ?? [])[1]);
/** Stations on a router's AP interfaces of one band (phy0 = 2.4 GHz, phy1 = 5 GHz on the lab boards). */
const stations = (ip: string, phy: string) =>
  sh(
    ip,
    `for i in $(iw dev | awk '/Interface/{print $2}' | grep '^${phy}-ap'); do iw dev $i station dump | awk '/^Station/{print $2}'; done; true`
  )
    .split('\n')
    .filter(Boolean);
const devRows = (page: Page) =>
  main(page)
    .locator('tbody tr')
    .filter({ hasText: /([0-9A-F]{2}:){5}[0-9A-F]{2}/i });
const probeRow = (page: Page) => main(page).locator('tbody tr').filter({ hasText: MAC.toUpperCase() });

let before: Record<string, string> = {};
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterAll(() => cleanupProbe(PEER));

test(`@dv5 ${rowId('DV5')} Devices: band / Wireless / AP pills = stations on R1 and R2; status views vs dhcp; Add static device in each`, async ({
  page
}) => {
  test.setTimeout(600_000);
  const ssid = uciGet(DUT, 'wireless.default_radio0.ssid');
  const key = uciGet(DUT, 'wireless.default_radio0.key');
  const held = probeWifiHeld(PEER, 'phy0', ssid, key, 150, MAC);
  expect(
    await waitFor(() => stations(DUT, 'phy0').includes(MAC), 90_000, 3000),
    'the held client is a station on the DUT 2.4 GHz'
  ).toBe(true);

  await signIn(page, DUT);
  await openRoute(page, 'devices');
  await expect(async () => {
    await main(page).getByRole('button', { name: 'Refresh' }).first().click();
    await expect(probeRow(page)).toHaveCount(1, { timeout: 5000 });
  }).toPass({ timeout: 90_000 });

  // Gateway: r1 = R1 (the DUT), r2 = R2 (its Adopted AP, read by the fleet view). Monitored AP: r1 = R2
  // (the DUT) and r2 is empty: an agent does not read other nodes, so R1's stations are not counted.
  const r1_24 = stations(DUT, 'phy0');
  const r1_5 = stations(DUT, 'phy1');
  const r2_24 = ON_AP ? [] : stations(PEER, 'phy0');
  const r2_5 = ON_AP ? [] : stations(PEER, 'phy1');
  console.log(
    `DV5 stations DUT 2.4=${r1_24.join(',')} 5=${r1_5.join(',')} other 2.4=${r2_24.join(',')} 5=${r2_5.join(',')}`
  );
  expect(
    await count(page, 'Filter by connection', /^2\.4 GHz \d+$/),
    '2.4 GHz pill = 2.4 GHz stations on R1 + R2'
  ).toBe(r1_24.length + r2_24.length);
  expect(await count(page, 'Filter by connection', /^5 GHz \d+$/), '5 GHz pill = 5 GHz stations on R1 + R2').toBe(
    r1_5.length + r2_5.length
  );
  expect(await count(page, 'Filter by connection', /^Wireless \d+$/), 'Wireless pill').toBe(
    r1_24.length + r1_5.length + r2_24.length + r2_5.length
  );
  const both = (w: string) => {
    proof(rowId('DV5'), w);
    if (!ON_AP) proof('DV5', w, 'Adopted AP');
  };
  both('band and Wireless pills count the stations both routers report');
  if (ON_AP) {
    await expect(
      main(page).getByRole('group', { name: 'Filter by AP / Node' }),
      'no AP / Node bar on a Monitored AP'
    ).toHaveCount(0);
    for (const re of [/^2\.4 GHz \d+$/, /^Wireless \d+$/]) {
      await pill(page, 'Filter by connection', re).click();
      await expect(probeRow(page), `${re}: client shown`).toHaveCount(1);
      await pill(page, 'Filter by connection', re).click();
    }
  } else {
    const r2Pill = main(page)
      .getByRole('group', { name: 'Filter by AP / Node' })
      .getByRole('button')
      .filter({ hasNot: page.getByText(/^(All APs|Gateway \(OpenWrt\))$/) })
      .last();
    expect(Number(((await r2Pill.innerText()).match(/(\d+)\s*$/) ?? [])[1]), "R2's pill = R2's stations").toBe(
      r2_24.length + r2_5.length
    );

    for (const [group, re, shown] of [
      ['Filter by connection', /^2\.4 GHz \d+$/, 1],
      ['Filter by connection', /^Wireless \d+$/, 1],
      ['Filter by AP / Node', /^Gateway \(OpenWrt\) \d+$/, 1]
    ] as const) {
      await pill(page, group, re).click();
      await expect(probeRow(page), `${re}: client shown`).toHaveCount(shown);
      await pill(page, group, re).click();
    }
    await r2Pill.click();
    await expect(probeRow(page), "R2's pill: R1's client not shown").toHaveCount(0);
    await expect(devRows(page)).toHaveCount(r2_24.length + r2_5.length);
    await r2Pill.click();
  }

  if (!ON_AP) both("a client on the Gateway's 2.4 GHz is under that band and the Gateway, not under the access point");
  // Status views.
  const hostsWithIp = sh(
    DUT,
    `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)=host$/\\1/p" | while read s; do uci -q get dhcp.$s.ip >/dev/null && echo $s; done; true`
  )
    .split('\n')
    .filter(Boolean).length;
  const macRules = Number(sh(DUT, 'uci show firewall | grep -c "\\.src_mac=" || true'));
  for (const view of ['Online', 'Offline', 'Static IP', 'Parental', 'Limited', 'Blocked']) {
    await main(page)
      .locator('.seg button, [role="tab"]')
      .filter({ hasText: new RegExp(`^${view}$`) })
      .first()
      .click();
    if (view === 'Static IP')
      await expect(devRows(page), 'Static IP rows = dhcp hosts with an address').toHaveCount(hostsWithIp);
    if (view === 'Blocked') expect(macRules, 'no MAC block rules in the firewall').toBe(0);
    if (['Parental', 'Limited', 'Blocked'].includes(view))
      await expect(devRows(page), `${view}: empty, as configured`).toHaveCount(0);
    if (view === 'Online') await expect(probeRow(page), 'Online shows the held client').toHaveCount(1);
    // HW-57: R2's DHCP is off, so no Add static device (or any static action), a Gateway link instead.
    if (ON_AP) {
      await expectStaticOnGateway(page, PEER);
      continue;
    }
    await main(page).getByRole('button', { name: '+ Add static device' }).click();
    const dlg = page.getByRole('dialog', { name: 'Add static device' });
    await expect(dlg.getByLabel('MAC address')).toBeVisible();
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await expect(dlg).toBeHidden();
  }
  await main(page).locator('.seg button, [role="tab"]').filter({ hasText: /^All$/ }).first().click();

  both(
    ON_AP
      ? "Static IP shows the hosts with an address in the access point's own dhcp"
      : 'Static IP shows the hosts with an address in dhcp'
  );
  both('Parental, Limited and Blocked are empty while no rule exists');
  const res = await held;
  expect(res.joined, res.detail).toBe(true);
  expect(changedConfigs(before, configSnapshot(DUT)), 'browsing + Cancel wrote nothing').toEqual([]);
  if (ON_AP) proof('DV5-MON', 'every view links to the Gateway instead of Add static device');
  else both('Add static device opens in every view and Cancel writes nothing');
  expect(uciChanges(DUT)).toBe('');
  if (ON_AP) expect(res.leaseServer, "the client's lease came from R1, not R2").toBe(PEER);
});
