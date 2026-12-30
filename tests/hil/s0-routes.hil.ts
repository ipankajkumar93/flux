// LAN > Ports & Routes on the Gateway (R1): add a static route 10.20.0.0/24 via R2 on lan, check it in
// uci and in the kernel routing table, then remove it; network is byte-exact at the end.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, keepChanges, pickTab } from './lib/ui';
import { DUT, PEER, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');
const kroute = () => trySh(DUT, 'ip -4 route show 10.20.0.0/24') ?? '';

let net0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  net0 = sh(DUT, 'uci export network');
  expect(kroute(), 'no such route yet').toBe('');
});
test.afterAll(() => {
  if (sh(DUT, 'uci export network') !== net0) {
    console.log('RT1 afterAll: restoring network');
    sh(DUT, `uci import network <<'EOF'\n${net0}\nEOF\nuci commit network; /etc/init.d/network reload; true`);
  }
});

test(`@mutate @rt1 ${rowId('RT1')} static route add (lan, 10.20.0.0/24 via the other router) → uci + kernel route → remove; byte-exact`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await pickTab(page, 'Ports & Routes').click();
  await main(page).getByRole('combobox', { name: 'Route interface' }).selectOption('lan');
  await main(page).getByRole('textbox', { name: 'Target network' }).fill('10.20.0.0');
  await main(page).getByRole('textbox', { name: 'Subnet mask' }).fill('255.255.255.0');
  await main(page).getByRole('textbox', { name: 'Gateway', exact: true }).fill(PEER);
  await main(page).getByRole('button', { name: 'Add route', exact: true }).click();
  await keepChanges(page, 120_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000), 'nothing left staged').toBe(true);

  const uci = sh(
    DUT,
    'uci show network | grep "=route$" -A0; uci show network | grep -E "\\.(target|netmask|gateway|interface)=" | grep -B0 -A0 route; true'
  );
  const sec = sh(DUT, `uci show network | sed -n "s/^network\\.\\([^.]*\\)\\.target='10\\.20\\.0\\.0'$/\\1/p"`).trim();
  expect(sec, `uci route section\n${uci}`).not.toBe('');
  expect(sh(DUT, `uci get network.${sec}.interface`)).toBe('lan');
  expect(sh(DUT, `uci get network.${sec}.netmask`)).toBe('255.255.255.0');
  expect(sh(DUT, `uci get network.${sec}.gateway`)).toBe(PEER);
  expect(
    await waitFor(
      () => new RegExp(`^10\\.20\\.0\\.0/24 via ${PEER.replace(/\./g, '\\.')} dev br-lan`).test(kroute()),
      30_000
    ),
    `kernel route: ${kroute()}`
  ).toBe(true);
  proof(rowId('RT1'), 'the route is in the configuration and in the routing table');
  await page.reload();
  await pickTab(page, 'Ports & Routes').click();
  await expect(main(page).getByText('10.20.0.0').first()).toBeVisible();
  proof(rowId('RT1'), 'the page lists it after a reload');

  await main(page).getByRole('button', { name: 'Remove route 10.20.0.0', exact: true }).click();
  await keepChanges(page, 120_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000), 'nothing left staged').toBe(true);
  expect(await waitFor(() => kroute() === '', 30_000), 'kernel route gone').toBe(true);
  expect(sh(DUT, 'uci export network'), 'network byte-exact').toBe(net0);
  proof(rowId('RT1'), 'removed: gone from both, network byte for byte as before');
});
