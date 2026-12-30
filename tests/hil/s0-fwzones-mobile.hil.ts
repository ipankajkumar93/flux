// Network & Security > Firewall & Offload on a phone (375 px): the zone cards' "NAT masquerading for
// <zone>" switches + "Apply <zone>" (FZ1 covers the desktop table). On the Gateway (R1):
//  - lan NAT on → srcnat_lan masquerades; off → gone, `masq` removed (HW-23).
//  - wan NAT off → srcnat_wan has no masquerade and R2 (a LAN client of R1) can no longer reach the
//    internet; on → masquerade back and R2 online again. Every Apply through the rollback timer (Keep).
// firewall equivalent to the start (same options and values; wan `masq` comes back at the section end).
// HIL_COLUMN=monitored re-runs it on R2 (FZ1m-MON; tests/hil/lib/dut.ts). R2 is a Wired AP: wan has no
// live device and R2 has no LAN clients behind a NAT of its own (R1 is its gateway, on R2's lan), so the
// srcnat chains are checked in R2's ruleset and wan NAT off must leave R2 online (its uplink is lan).
// On an AP the file is also put back byte-exact (afterAll) and that is asserted. Adopted: Managed by Gateway.
import { test, expect, type Page } from '@playwright/test';
import { AP, sh, trySh, uciChanges, uciEquivalent, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, ON_AP, rowId, expectColumn } from './lib/dut';
import {
  skipAdopted,
  expectDutReachable,
  expectFw4Loaded,
  restoreFirewall,
  keepIfReachable,
  awaitDutBack
} from './lib/fwcol';
import { proof } from './lib/proof';

skipAdopted();
test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');
const chain = (c: string) => trySh(DUT, `nft list chain inet fw4 ${c}`) ?? '';
const masq = (z: string) => /masquerade/.test(chain(`srcnat_${z}`));
const r2Online = () => /[1-9] packets received/.test(trySh(AP, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');
const ID = rowId('FZ1m');
let fw0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  expectFw4Loaded();
  fw0 = sh(DUT, 'uci export firewall');
  expect(masq('wan') && !masq('lan'), 'baseline: wan masquerades, lan does not').toBe(true);
  expect(r2Online(), 'R2 reaches the internet through R1').toBe(true);
});
test.afterAll(async () => {
  await awaitDutBack();
  if (sh(DUT, 'uci export firewall') !== fw0) {
    console.log(`${ID} afterAll: restoring firewall`);
    sh(DUT, `uci import firewall <<'EOF'\n${fw0}\nEOF\nuci commit firewall; fw4 reload; true`);
  }
});

async function nat(page: Page, z: string, on: boolean) {
  const t = main(page).getByRole('checkbox', { name: `NAT masquerading for ${z}`, exact: true });
  await expect(t).toBeVisible();
  if ((await t.isChecked()) !== on) await t.click({ force: true });
  await main(page)
    .getByRole('button', { name: `Apply ${z}`, exact: true })
    .click();
  await keepIfReachable(page, 120_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
  expectDutReachable(`${z} NAT kept`);
}

test(`@mutate @fz1m ${ID} Firewall zone cards (375 px): lan + wan NAT switches → fw4 srcnat + R2 internet; config restored`, async ({
  page
}) => {
  test.setTimeout(900_000);
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, DUT);
  await openRoute(page, 'firewall-offload');

  await nat(page, 'lan', true);
  expect(await waitFor(() => masq('lan'), 30_000), 'srcnat_lan masquerades').toBe(true);
  await nat(page, 'lan', false);
  expect(await waitFor(() => !masq('lan'), 30_000), 'srcnat_lan without masquerade').toBe(true);

  await nat(page, 'wan', false);
  expect(await waitFor(() => !masq('wan'), 30_000), 'srcnat_wan without masquerade').toBe(true);
  // Gateway: R2 is a LAN client behind R1's wan NAT. AP: R2 itself is the DUT and leaves through lan.
  if (ON_AP) expect(r2Online(), 'R2 still online: its uplink is lan, not wan').toBe(true);
  else expect(await waitFor(() => !r2Online(), 60_000, 5000), 'R2 (LAN client) cut off from the internet').toBe(true);
  if (ON_AP) proof('FZ1m-MON', 'NAT of the unused internet zone off: the access point stays online');
  else proof('FZ1m', 'NAT off for the internet zone: a LAN device has no internet');
  await nat(page, 'wan', true);
  expect(await waitFor(() => masq('wan'), 30_000), 'srcnat_wan masquerades again').toBe(true);
  expect(await waitFor(() => r2Online(), 60_000, 5000), 'R2 online again').toBe(true);
  if (ON_AP) proof('FZ1m-MON', 'NAT on and off is in the live rules');
  else proof('FZ1m', 'NAT on: it is back');
  await expect(main(page).locator('.tbl-desktop').first(), 'the cards, not the table').toBeHidden();
  proof(rowId('FZ1m'), 'the zone cards work on a phone screen');

  const fw1 = sh(DUT, 'uci export firewall');
  expect(uciEquivalent(fw1, fw0), 'firewall: same sections, options and values (lists in order)').toBe(true);
  if (fw1 !== fw0)
    console.log(`${ID} firewall: only option order differs (wan masq re-added at the end of its section)`);
  if (ON_AP) {
    if (fw1 !== fw0) restoreFirewall(DUT, fw0);
    expect(sh(DUT, 'uci export firewall'), 'R2 firewall byte-exact').toBe(fw0);
    expect(uciChanges(DUT), 'nothing staged').toBe('');
    expectDutReachable('after restore');
  }
  proof(rowId('FZ1m'), 'settings as before');
});
