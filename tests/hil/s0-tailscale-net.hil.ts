// TS-02, the part without an account: the internet line hands out an address in 100.64.0.0/10 (carrier NAT), the range
// Tailscale uses itself. The line is lib/ispLine.ts: R2 is the provider, by DHCP.
import { expect, test } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { CGNAT_NET, LINE, closeLine, ispDhcp, openLine, wanOnline } from './lib/ispLine';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { GW, sh, trySh, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway row');
let packages: PackageState;
test.beforeAll(() => {
  expectColumn();
  packages = packageState(GW);
});
test.afterAll(async () => {
  await closeLine();
  dropPackages(packages, ['tailscale'], ['/etc/tailscale']);
});

test('@mutate @tsnet TS-02 An outside address in 100.64.0.0/10 is named on the Tailscale page', async ({ page }) => {
  test.setTimeout(1_200_000);
  addPackage(GW, 'tailscale');
  await openLine();
  ispDhcp(CGNAT_NET);
  sh(
    GW,
    `uci set network.wan.device='${LINE}'; uci set network.wan.proto='dhcp'; uci commit network; ubus call network reload; ifup wan`
  );
  const line = await wanOnline(CGNAT_NET, 90_000);
  expect(line.address).toMatch(/^100\.64\./);
  expect(await waitFor(() => (trySh(GW, 'pidof tailscaled') ?? '') !== '', 60_000), 'tailscaled runs').toBe(true);
  await signIn(page, GW);
  await openRoute(page, 'tailscale');
  await expect(page.locator('.main .statechip').first()).toBeVisible({ timeout: 60_000 });
  await expect(
    page
      .locator('.main .notice')
      .filter({ hasText: /100\.64\./ })
      .first(),
    'the page names the clash of the ranges'
  ).toBeVisible({ timeout: 30_000 });
  proof('TS-02', 'an outside address in 100.64.0.0/10: the conflict is named');
});
