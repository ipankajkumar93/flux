// Local Network next to a WireGuard tunnel: LAN-11 (its interface on the Interfaces tab) and ROUTE-03 (a target the
// tunnel already serves). Installs wireguard-tools on the Gateway and removes it with what it brought; the network
// service starts twice, so the LAN is away for about 20 s each time.
import { expect, test, type Page } from '@playwright/test';
import { ON_AP, expectColumn, uplinkOf } from './lib/dut';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  restoreConfigs,
  sh,
  shIn,
  trySh,
  uciChanges,
  waitFor
} from './lib/router';
import { openRoute, pickTab, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const online = () => trySh(GW, 'ping -c2 -W3 1.1.1.1 >/dev/null 2>&1 && echo ok', 20_000) === 'ok';
let before: Record<string, string> = {};
let packages: PackageState | null = null;
async function restartNetwork() {
  trySh(GW, '(/etc/init.d/network restart >/dev/null 2>&1 &)');
  await new Promise((r) => setTimeout(r, 15_000));
  expect(await waitFor(online, 150_000, 5000), 'R1 online after the restart').toBe(true);
}
test.beforeAll(async () => {
  test.setTimeout(600_000);
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  packages = packageState(GW);
  addPackage(GW, 'wireguard-tools');
  await restartNetwork(); // netifd reads its protocols only when it starts
  sh(
    GW,
    `k=$(wg genkey); p=$(wg genkey | wg pubkey)
uci batch <<'EOF'
set network.hilvpn=interface
set network.hilvpn.proto='wireguard'
add_list network.hilvpn.addresses='10.33.0.1/24'
set network.hilpeer=wireguard_hilvpn
add_list network.hilpeer.allowed_ips='10.22.0.0/24'
set network.hilpeer.route_allowed_ips='1'
EOF
uci set network.hilvpn.private_key="$k"; uci set network.hilpeer.public_key="$p"; uci commit network; ubus call network reload`
  );
});
test.afterAll(async () => {
  test.setTimeout(600_000);
  if (!packages) return;
  restoreConfigs(GW, before);
  dropPackages(packages, ['wireguard-tools']);
  await restartNetwork();
  expect(changedConfigs(before, configSnapshot(GW)), 'configuration as before').toEqual([]);
});

test('@mutate @vpnlan ROUTE-03 A target that a VPN already serves is refused and names it', async ({ page }) => {
  test.setTimeout(300_000);
  expect(
    await waitFor(() => /dev hilvpn/.test(trySh(GW, 'ip -4 route show 10.22.0.0/24') ?? ''), 60_000),
    'the tunnel has its route'
  ).toBe(true);
  const start = configSnapshot(GW);
  await signIn(page, GW);
  await openRoute(page, 'local-network');
  await pickTab(page, 'Ports & Routes').click();
  await main(page).getByRole('combobox', { name: 'Route interface' }).selectOption('lan');
  await main(page).getByRole('textbox', { name: 'Target network' }).fill('10.22.0.0');
  await main(page).getByRole('textbox', { name: 'Subnet mask' }).fill('255.255.255.0');
  await main(page).getByRole('textbox', { name: 'Gateway', exact: true }).fill(AP);
  await main(page).getByRole('button', { name: 'Add route', exact: true }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /10\.22\.0\.0\/24.*hilvpn/ })
      .first()
  ).toBeVisible({
    timeout: 20_000
  });
  expect(changedConfigs(start, configSnapshot(GW))).toEqual([]);
  expect(uciChanges(GW)).toBe('');
  proof('ROUTE-03', 'a target that a VPN already serves is refused and names it');
});

test('@mutate @vpnlan LAN-11 Restart, Stop and Start of a guest network and a WireGuard tunnel', async ({ page }) => {
  test.setTimeout(400_000);
  sh(
    GW,
    `uci batch <<'EOF'
set network.hil_brg=device
set network.hil_brg.name='br-hilg'
set network.hil_brg.type='bridge'
set network.hil_brg.bridge_empty='1'
set network.hilguest=interface
set network.hilguest.proto='static'
set network.hilguest.device='br-hilg'
set network.hilguest.ipaddr='192.168.248.1/24'
commit network
EOF
ubus call network reload`
  );
  const st = (i: string) =>
    JSON.parse(sh(GW, `ubus call network.interface.${i} status`)) as { up: boolean; uptime?: number };
  await signIn(page, GW);
  await openRoute(page, 'local-network/interfaces');
  for (const name of ['hilguest', 'hilvpn']) {
    const row = main(page)
      .locator('.tbl-desktop tbody tr')
      .filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
    const chip = row.locator('.statechip');
    const press = async (what: string) => {
      await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
      await row.getByRole('button', { name: what, exact: true }).click();
      await expect(
        page
          .locator('.toast')
          .filter({ hasText: `Interface "${name}" updated` })
          .first()
      ).toBeVisible({
        timeout: 30_000
      });
    };
    expect(await waitFor(() => (st(name).uptime ?? 0) > 5, 60_000), `${name} is up`).toBe(true);
    const up0 = st(name).uptime!;
    await press('Restart');
    expect(await waitFor(() => st(name).up && (st(name).uptime ?? 1e9) < up0, 60_000)).toBe(true);
    await expect(chip).toHaveText('Up', { timeout: 60_000 });
    await press('Stop');
    expect(await waitFor(() => !st(name).up, 30_000)).toBe(true);
    await expect(chip).toHaveText('Down', { timeout: 60_000 });
    if (name === 'hilvpn') expect(trySh(GW, 'wg show hilvpn'), 'no tunnel while stopped').toBeNull();
    await press('Start');
    expect(await waitFor(() => st(name).up, 60_000)).toBe(true);
    await expect(chip).toHaveText('Up', { timeout: 60_000 });
  }
  expect(trySh(GW, 'wg show hilvpn'), 'the tunnel is back').not.toBeNull();
  proof('LAN-11', 'the same for a guest network and a WireGuard server');
});

// R1's own traffic leaves through a tunnel to R2, which sends it on over R1's Wi-Fi uplink (rule for R2's address).
test("@mutate @vpnlan SPD-03 A VPN carries the router's own traffic: the speed test names the line", async ({
  page
}) => {
  test.setTimeout(600_000);
  const PORT = 18530;
  const far = packageState(AP);
  const up = uplinkOf(GW);
  const dev = sh(GW, `ubus call network.interface.${up.iface} status | jsonfilter -e '@.l3_device'`).trim();
  const log0 = trySh(GW, 'cat /tmp/flux-speedtest.jsonl');
  try {
    addPackage(AP, 'wireguard-tools');
    const pub = sh(GW, 'uci get network.hilvpn.private_key | wg pubkey').trim();
    const farPub = sh(
      AP,
      `umask 077; wg genkey > /tmp/hilfar.key; ip link add hilfar type wireguard; wg set hilfar private-key /tmp/hilfar.key listen-port ${PORT} peer '${pub}' allowed-ips 10.33.0.1/32
ip addr add 10.33.0.2/24 dev hilfar; ip link set hilfar up; wg pubkey < /tmp/hilfar.key; rm -f /tmp/hilfar.key
nft insert rule inet fw4 forward iifname hilfar accept comment '"hilfar"'; nft insert rule inet fw4 forward oifname hilfar accept comment '"hilfar"'
nft add table inet hilfar; nft add chain inet hilfar nat '{ type nat hook postrouting priority 90; }'; nft add rule inet hilfar nat iifname hilfar oifname br-lan masquerade`
    ).trim();
    expect(farPub).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    sh(
      GW,
      `ip rule add from ${AP} lookup 178 prio 178; ip route replace default via ${up.nexthop} dev ${dev} table 178`
    );
    sh(
      GW,
      `uci batch <<'EOF'
set network.hilpeer.public_key='${farPub}'
set network.hilpeer.endpoint_host='${AP}'
set network.hilpeer.endpoint_port='${PORT}'
delete network.hilpeer.allowed_ips
add_list network.hilpeer.allowed_ips='0.0.0.0/0'
set network.${up.iface}.defaultroute='0'
commit network
EOF
ubus call network reload`
    );
    const through = () => /dev hilvpn/.test(trySh(GW, 'ip route get 1.1.1.1') ?? '') && online();
    expect(await waitFor(through, 90_000), 'R1 is online through the tunnel').toBe(true);
    await signIn(page, GW);
    await openRoute(page, 'speed-uptime');
    await main(page).getByLabel('Engine', { exact: true }).selectOption('http');
    await main(page).getByRole('button', { name: 'Run speed test' }).click();
    await expect(
      page
        .locator('.toast')
        .filter({ hasText: /Speed test: ↓ [\d.]+ Mbps/ })
        .first()
    ).toBeVisible({ timeout: 120_000 });
    await expect(main(page).locator('.tbl-desktop tbody tr').first()).toContainText(/VPN|hilvpn/i, { timeout: 10_000 });
    proof('SPD-03', "VPN for the router's own traffic: the page says through which line the test went");
  } finally {
    restoreConfigs(GW, before);
    trySh(GW, 'while ip rule del prio 178 2>/dev/null; do :; done; ip route flush table 178 2>/dev/null; true');
    if (log0 === null) trySh(GW, 'rm -f /tmp/flux-speedtest.jsonl /tmp/flux-speedtest.job');
    else shIn(GW, 'cat > /tmp/flux-speedtest.jsonl', `${log0.replace(/\n$/, '')}\n`);
    trySh(
      AP,
      `ip link del hilfar 2>/dev/null; nft delete table inet hilfar 2>/dev/null; for h in $(nft -a list chain inet fw4 forward | sed -n 's/.*comment "hilfar" # handle \\([0-9]*\\)$/\\1/p'); do nft delete rule inet fw4 forward handle $h; done; true`
    );
    dropPackages(far, ['wireguard-tools']);
    expect(await waitFor(online, 120_000), 'R1 online again').toBe(true);
  }
});
