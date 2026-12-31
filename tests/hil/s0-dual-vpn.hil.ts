// DWAN-03: the WireGuard kill switch next to Dual WAN. The tunnel of the Gateway leads to nobody, so it is down; the
// protected device may then reach the internet over neither line, also after a change of line.
import { expect, test, type Page } from '@playwright/test';
import { MAC, closeDual, connect, device, lineNow, lines, openDual, setDual } from './lib/dualLine';
import { ON_AP, expectColumn } from './lib/dut';
import { ispDead } from './lib/ispLine';
import { proof } from './lib/proof';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { clickIfShown, openRoute, pickTab, signIn } from './lib/ui';
import { WG_PKG, wgInstall } from './lib/wgPeer';
import { dropPackages, packageState, type PackageState } from './lib/packages';

test.skip(ON_AP, 'Gateway row');
const main = (page: Page) => page.locator('.main');
let packages: PackageState | null = null;
test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  expectColumn();
  packages = packageState(GW);
  await wgInstall(GW, true); // before the second line: a restart of the network would take that away
  await openDual();
});
test.afterAll(async () => {
  test.setTimeout(900_000);
  await closeDual();
  if (packages) dropPackages(packages, [WG_PKG]);
  // netifd forgets the protocol only when it starts again.
  trySh(GW, '(/etc/init.d/network restart >/dev/null 2>&1 &)');
  await new Promise((r) => setTimeout(r, 15_000));
  expect(await waitFor(() => trySh(GW, 'ping -c1 -W3 1.1.1.1 >/dev/null 2>&1 && echo y') === 'y', 150_000, 5000)).toBe(
    true
  );
});

test('@mutate @dualvpn DWAN-03 Kill switch: nothing leaves over the second line while the tunnel is down', async ({
  page
}) => {
  test.setTimeout(900_000);
  sh(
    GW,
    `k=$(wg genkey); p=$(wg genkey | wg pubkey)
uci batch <<'EOF'
set network.hilvpn=interface
set network.hilvpn.proto='wireguard'
add_list network.hilvpn.addresses='10.33.0.2/32'
set network.hilpeer=wireguard_hilvpn
add_list network.hilpeer.allowed_ips='0.0.0.0/0'
set network.hilpeer.endpoint_host='192.0.2.1'
set network.hilpeer.endpoint_port='51820'
add_list firewall.@zone[1].network='hilvpn'
EOF
uci set network.hilvpn.private_key="$k"; uci set network.hilpeer.public_key="$p"; uci commit network; uci commit firewall
ubus call network reload; /etc/init.d/firewall reload >/dev/null 2>&1`
  );
  expect(sh(GW, 'uci get firewall.@zone[1].name')).toBe('wan');
  await signIn(page, GW);
  await setDual(page, 'failover');
  expect(
    await waitFor(() => lineNow() === 'first', 60_000),
    'control: without the kill switch the device is online'
  ).toBe(true);

  await openRoute(page, 'wireguard-openvpn');
  await pickTab(page, 'Client · connect out').click();
  const card = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: /^WireGuard kill switch/ }) });
  await card.getByRole('checkbox', { name: 'Block direct WAN leaks' }).check({ force: true });
  await card.locator('#ks-iface').selectOption('hilvpn');
  await card.locator('#ks-scope').selectOption('selected');
  await card.locator('#ks-devs').fill(MAC);
  await card.locator('button.btn.primary').click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: 'Apply', exact: true }), 5000);
  const rule = () => new RegExp(`${MAC}.*Flux-WG-KS-Block-v4`, 'i').test(sh(GW, 'nft list table inet fw4'));
  expect(await waitFor(rule, 90_000), 'the rule is in the kernel').toBe(true);
  expect(await waitFor(() => uciChanges(GW) === '', 60_000)).toBe(true);
  sh(GW, 'conntrack -D -s ' + device.ip + ' >/dev/null 2>&1; true');

  const shut = (when: string) => {
    lines();
    expect(connect(6), `${when}: no answer`).toBe(0);
    expect(lines(), `${when}: nothing on either line`).toEqual([0, 0]);
  };
  shut('first line in use');
  ispDead(true);
  await page.waitForTimeout(50_000); // longer than a change of line takes
  expect(
    trySh(GW, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo y'),
    'the router itself is online over the second'
  ).toBe('y');
  shut('second line in use');
  proof(
    'DWAN-03',
    'WireGuard kill switch and Dual WAN: with the tunnel down nothing of the device leaves over the second line'
  );
});
