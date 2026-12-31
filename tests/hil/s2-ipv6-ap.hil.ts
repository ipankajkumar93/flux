// IP6-05 (R2 adopted): router advertisements turned on on the access point are found and turned off from the Gateway,
// and the IPv6 page of the access point leaves them to the Gateway.
import { expect, test, type Page } from '@playwright/test';
import { proofAs } from './lib/proofAs';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  restoreConfigs,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { clickIfShown, openRoute, signIn } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const NFT = 'hil_ra';
let before: Record<string, string> = {};
test.beforeAll(() => {
  expect(sh(AP, 'ubus call flux.mesh status | jsonfilter -e @.role'), 'R2 is adopted').not.toBe('standalone');
  expect(uciGet(AP, 'dhcp.lan.ra'), 'starts without advertisements').toBe('disabled');
  before = configSnapshot(AP);
});
test.afterAll(() => {
  trySh(GW, `nft delete table inet ${NFT}; true`);
  restoreConfigs(AP, before);
  sh(AP, 'ip -6 addr del fd48:1::1/64 dev br-lan 2>/dev/null; /etc/init.d/odhcpd restart; true');
});
/** Router advertisements of R2 that arrived on the LAN side of the Gateway since the last call. */
const heard = () => {
  const n = Number(/packets (\d+)/.exec(sh(GW, `nft list table inet ${NFT}`))?.[1]);
  sh(GW, `nft reset rules table inet ${NFT} >/dev/null`);
  return n;
};

test('@mutate @ip6ap IP6-05 Advertisements on the access point: found, turned off, silent', async ({ page }) => {
  test.setTimeout(900_000);
  const mac = sh(AP, 'cat /sys/class/net/br-lan/address');
  sh(
    GW,
    `nft add table inet ${NFT}; nft add chain inet ${NFT} c '{ type filter hook input priority -300; }'
nft add rule inet ${NFT} c iifname br-lan icmpv6 type nd-router-advert ether saddr ${mac} counter`
  );
  // A network of its own on the bridge, or odhcpd has nothing to announce.
  sh(
    AP,
    `ip -6 addr add fd48:1::1/64 dev br-lan; sleep 2; uci set dhcp.lan.ignore=0; uci set dhcp.lan.ra=server; uci set dhcp.lan.dhcpv6=server
uci set dhcp.lan.dhcpv4=disabled; uci commit dhcp; /etc/init.d/odhcpd restart`
  );
  expect(await waitFor(() => heard() > 0, 60_000), 'control: its advertisements are on the LAN').toBe(true);

  await signIn(page, GW);
  await openRoute(page, 'config-health');
  await clickIfShown(main(page).getByRole('button', { name: 'Rescan Fleet' }), 30_000);
  const finding = () => main(page).locator('*').filter({ hasText: 'DHCP/RA server still active on Adopted AP' }).last();
  await expect(finding()).toBeVisible({ timeout: 90_000 });
  proofAs(
    'IP6-05',
    'advertisements turned on on the access point: Config Health on the Gateway names them',
    'Gateway',
    'Adopted AP'
  );
  await main(page).getByRole('button', { name: 'Disable AP DHCPv4 & IPv6 RA' }).first().click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^(Apply|Fix|Disable)/ }), 5000);
  expect(
    await waitFor(
      () => uciGet(AP, 'dhcp.lan.ra') === 'disabled' && uciGet(AP, 'dhcp.lan.dhcpv6') === 'disabled',
      120_000
    )
  ).toBe(true);
  expect(await waitFor(() => uciChanges(AP) === '', 60_000)).toBe(true);
  await clickIfShown(main(page).getByRole('button', { name: 'Rescan Fleet' }), 60_000);
  await expect(main(page).getByText('DHCP/RA server still active on Adopted AP')).toHaveCount(0, { timeout: 90_000 });
  proofAs('IP6-05', 'the fix turns them off and the finding goes', 'Gateway', 'Adopted AP');
  await page.waitForTimeout(5000);
  heard();
  sh(AP, 'ping -6 -c 1 -W 1 ff02::2%br-lan >/dev/null 2>&1; true');
  // Longer than the longest pause between two advertisements (600 s would be too long to wait): a restart asks at once.
  sh(AP, '/etc/init.d/odhcpd restart');
  await page.waitForTimeout(60_000);
  expect(heard(), 'silent').toBe(0);
  expect(sh(GW, 'ubus call dhcp ipv6ra'), 'the Gateway still announces').toContain('br-lan');
  proofAs('IP6-05', "only the Gateway's advertisements reach a device after it", 'Gateway', 'Adopted AP');
  expect(
    changedConfigs(
      { network: before.network!, wireless: before.wireless! },
      { network: configSnapshot(AP).network!, wireless: configSnapshot(AP).wireless! }
    )
  ).toEqual([]);
});

test('@ip6ap IP6-05 The IPv6 page of an Adopted AP has no switch', async ({ page }) => {
  await signIn(page, AP);
  await openRoute(page, 'ipv6');
  await expect(main(page)).toContainText(/Gateway/, { timeout: 30_000 });
  await expect(main(page).getByRole('combobox', { name: 'Hand out IPv6 to devices' })).toHaveCount(0);
  await expect(main(page).getByRole('checkbox', { name: 'IPv6 on the internet connection' })).toHaveCount(0);
  await expect(main(page).getByRole('button', { name: 'Apply', exact: true })).toHaveCount(0);
  proofAs(
    'IP6-05',
    'on an Adopted AP the IPv6 page is managed by the Gateway and offers no switch',
    'Gateway',
    'Adopted AP'
  );
});
