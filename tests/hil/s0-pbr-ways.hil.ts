// VPN Routing with real packets: PBR-01 one device through the tunnel, the rest direct | PBR-02 two rules, the tunnel
// down, a second uplink | PBR-03 a new address, IPv6. The provider answers for the whole internet (lib/vpnProvider.ts),
// so a web request tells the way: through-n, direct or none. Every row starts with a file for all addresses, as
// providers hand them out.
import { expect, test, type Page } from '@playwright/test';
import { putBoth, takeBoth } from './lib/both';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { LINE, PUBLIC_NET, closeLine, ispDhcp, openLine, wanState } from './lib/ispLine';
import { joinLan, type LanDevice } from './lib/lanDevice';
import { freeLanIp, laptopBehindGateway, lanServer, stopLanServers } from './lib/outside';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { expectLineRoute } from './lib/lineRoute';
import { proof } from './lib/proof';
import { AP, GW, dropLease, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn } from './lib/ui';
import {
  addClient,
  addRouteRule,
  deviceAsks,
  deviceWay,
  forgetDeviceWays,
  forgetNames,
  forgetV6,
  laptopWay,
  namesOnLine,
  openRouting,
  routerWay,
  startProvider,
  stopProviders,
  turnOnPbr,
  v6Leak
} from './lib/vpnProvider';
import { WG_PKG, wgInstall } from './lib/wgPeer';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
let before: ReturnType<typeof takeBoth>;
let packages: PackageState[] = [];
let lineIn = false;
let phone: LanDevice | null = null;

test.beforeAll(async () => {
  test.setTimeout(900_000);
  expectColumn();
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
  packages = [packageState(GW), packageState(AP)];
  await wgInstall(GW, true);
  await wgInstall(AP, false);
  addPackage(GW, 'pbr');
  before = takeBoth();
});
test.afterEach(async () => {
  forgetNames();
  forgetV6();
  forgetDeviceWays();
  trySh(AP, 'nft delete table inet hil_lane 2>/dev/null; true');
  laptopBehindGateway(false);
  if (phone) {
    const { mac } = phone;
    await phone.stop();
    dropLease(GW, mac);
  }
  phone = null;
  if (lineIn) await closeLine();
  lineIn = false;
  stopLanServers();
  stopProviders();
  putBoth(before);
  await expectLineRoute(GW);
});
test.afterAll(() => packages.forEach((p) => dropPackages(p, ['pbr', WG_PKG])));

const goes = (ip: string, way: string) => waitFor(() => deviceWay(ip) === way, 90_000);
async function removeRules(page: Page, src: string): Promise<void> {
  await openRouting(page);
  const rows = main(page).locator('.devrow2').filter({ hasText: src });
  for (let n = await rows.count(); n > 0; n--) {
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
    await rows.first().getByRole('button', { name: 'Remove' }).click();
    await expect(rows).toHaveCount(n - 1, { timeout: 240_000 });
  }
}

test('@mutate @pbrway PBR-01 One device through the tunnel, the others and the router direct', async ({ page }) => {
  test.setTimeout(1_200_000);
  const device = lanServer();
  laptopBehindGateway(true);
  expect([deviceWay(device.ip), laptopWay(), routerWay()], 'without a VPN').toEqual(['direct', 'direct', 'direct']);
  await signIn(page, GW);
  await turnOnPbr(page);
  const id = await addClient(page, 'hil pbr', startProvider(1).file);
  await addRouteRule(page, device.ip, id);
  const pbrOk = await goes(device.ip, 'through-1');
  if (!pbrOk) {
    console.log('PBR-01 diag:', trySh(GW, 'ip route; echo ---; ip rule; echo ---; wg show; echo ---; /etc/init.d/pbr status'));
  }
  expect(pbrOk, 'the device with the rule').toBe(true);
  proof('PBR-01', 'the device with a rule goes through the tunnel');

  // Names: the device asks the Gateway for names nobody asked before; none may show on the internet line.
  const label = () => Math.random().toString(36).slice(2, 10).padEnd(8, 'x');
  const known = label();
  const seenKnown = namesOnLine(known);
  sh(
    GW,
    `d=$(ubus call network.interface.wwan status | jsonfilter -e '@.route[0].nexthop'); nslookup ${known}.example.com $d >/dev/null 2>&1; true`,
    30_000
  );
  expect(seenKnown(), 'the counter sees a name on the line').toBeGreaterThan(0);
  const secret = label();
  const seen = namesOnLine(secret);
  deviceAsks(device.ip, `${secret}.example.com`);
  expect(seen(), 'questions of the device on the internet line').toBe(0);
  proof('PBR-01', 'the names of the device do not leak past the tunnel');

  expect(laptopWay(), 'a device without a rule').toBe('direct');
  proof('PBR-01', 'another device goes out directly');
  expect(routerWay(), 'the router').toBe('direct');
  proof('PBR-01', 'the router itself goes out directly');
  await removeRules(page, device.ip);
  expect(await goes(device.ip, 'direct'), 'the device without its rule').toBe(true);
  proof('PBR-01', 'rule removed: it goes out directly');
});

test('@mutate @pbrway PBR-02 Two rules for one device, the tunnel down', async ({ page }) => {
  test.setTimeout(1_200_000);
  const device = lanServer();
  await signIn(page, GW);
  await turnOnPbr(page);
  const one = await addClient(page, 'hil a', startProvider(1).file);
  const two = await addClient(page, 'hil b', startProvider(2).file);
  // Both orders: a tunnel that carries everything anyway must not look like a rule that counts.
  for (const [first, second, way] of [
    [one, two, 'through-1'],
    [two, one, 'through-2']
  ] as const) {
    await addRouteRule(page, device.ip, first);
    await addRouteRule(page, device.ip, second);
    expect(await goes(device.ip, way), `${first} stands first`).toBe(true);
    await page.reload();
    await openRouting(page);
    const rows = await main(page).locator('.devrow2').filter({ hasText: device.ip }).locator('small').allInnerTexts();
    expect(rows).toEqual([`${device.ip} → ${first}`, `${device.ip} → ${second}`]);
    if (way === 'through-1') await removeRules(page, device.ip);
  }
  proof('PBR-02', 'two rules for one device: the first counts');
  proof('PBR-02', 'the page shows the order');

  await removeRules(page, device.ip);
  await addRouteRule(page, device.ip, two);
  expect(await goes(device.ip, 'through-2')).toBe(true);
  sh(GW, `ifdown ${two}; ifdown ${one}`);
  await waitFor(() => trySh(GW, `ip link show ${two}`) === null, 30_000);
  expect(await waitFor(() => routerWay() === 'direct', 60_000), 'the line itself works').toBe(true);
  await new Promise((r) => setTimeout(r, 15_000)); // pbr reloads after an interface event
  const way = deviceWay(device.ip);
  await openRouting(page);
  const says = main(page).getByText(
    way === 'none' ? /tunnel is down.*(no internet|blocked|offline)/is : /tunnel is down.*(direct|internet line|ISP)/is
  );
  await expect(says.first(), `the device goes ${way} while the tunnel is down, and the page says so`).toBeVisible({
    timeout: 30_000
  });
  proof('PBR-02', 'tunnel down: the device does what the page says');
});

test('@mutate @pbrway PBR-02 A rule for one of two internet lines', async ({ page }) => {
  test.setTimeout(900_000);
  await openLine();
  lineIn = true;
  ispDhcp(PUBLIC_NET);
  // Both lines have a way to the internet; the Wi-Fi uplink is the better one.
  sh(
    GW,
    `uci set network.wan.device='${LINE}'; uci set network.wan.proto='dhcp'; uci set network.wan.metric='20'; uci set network.wwan.defaultroute='1'; uci set network.wwan.metric='10'; uci commit network; ubus call network reload; ifup wan`
  );
  expect(
    await waitFor(
      () => wanState().up && wanState('wwan').up && sh(GW, 'ip route show default').split('\n').length === 2,
      120_000
    ),
    'two default routes'
  ).toBe(true);
  sh(
    AP,
    "nft add table inet hil_lane; nft add chain inet hil_lane in '{ type filter hook prerouting priority -300; }'; nft add rule inet hil_lane in iifname hilisp ip daddr 1.1.1.1 tcp flags syn counter"
  );
  const onLine = () => Number(/packets (\d+)/.exec(sh(AP, 'nft list chain inet hil_lane in'))?.[1] ?? 0);
  const device = lanServer();
  expect(deviceWay(device.ip)).toBe('direct');
  expect(onLine(), 'without a rule: over the better line').toBe(0);
  await signIn(page, GW);
  await turnOnPbr(page);
  await addRouteRule(page, device.ip, 'wan');
  expect(
    await waitFor(() => deviceWay(device.ip) === 'direct' && onLine() > 0, 90_000),
    'the device goes out over the line of the rule'
  ).toBe(true);
  const was = onLine();
  expect(routerWay()).toBe('direct');
  expect(onLine(), 'the router keeps the better line').toBe(was);
  proof('PBR-02', 'a rule for an uplink of two goes out there');
});

for (const part of ['form', 'address', 'IPv6'] as const)
  test(`@mutate @pbrway PBR-03 A device whose address changes: ${part}`, async ({ page }) => {
    test.setTimeout(1_200_000);
    const mac = '02:48:0b:00:00:03';
    phone = await joinLan(mac);
    laptopBehindGateway(true);
    await signIn(page, GW);
    await turnOnPbr(page);
    if (part === 'form') {
      const uplink = sh(GW, 'uci get pbr.config.uplink_interface');
      await addRouteRule(page, phone.ip, uplink);
      const src = sh(DUT, 'uci show pbr | sed -n "s/.*src_addr=\'\\(.*\\)\'/\\1/p" | tail -1');
      const reserved = sh(GW, `uci show dhcp | grep -ci '${mac}'; true`) !== '0';
      const asked = await page
        .locator('.main .notice, .toast, [role=dialog]')
        .filter({ hasText: /fixed address|reserv/i })
        .count();
      expect(src.toLowerCase().includes(mac) || reserved || asked > 0, `the rule is for ${src}, without a word`).toBe(
        true
      );
      proof('PBR-03', 'the page asks for a fixed address or uses the MAC address');
      return;
    }
    const leaks = part === 'IPv6' ? v6Leak('hilsta') : null;
    if (leaks) expect(leaks(), 'IPv6 of the device gets out without a rule').toBeGreaterThan(0);
    const id = await addClient(page, 'hil move', startProvider(1).file);
    await addRouteRule(page, phone.ip, id);
    expect(await goes(phone.ip, 'through-1')).toBe(true);
    if (leaks) {
      expect(leaks(), 'IPv6 packets of the device beside the tunnel').toBe(0);
      proof('PBR-03', 'the IPv6 of the device does not go around the tunnel');
      return;
    }
    const old = phone.ip;
    await phone.stop();
    phone = null;
    dropLease(GW, mac);
    const now = freeLanIp([old]);
    sh(
      GW,
      `uci batch <<'X'\nset dhcp.hil_move=host\nset dhcp.hil_move.mac='${mac}'\nset dhcp.hil_move.ip='${now}'\ncommit dhcp\nX\n/etc/init.d/dnsmasq restart`
    );
    phone = await joinLan(mac);
    expect(phone.ip, 'the device got another address').toBe(now);
    expect(laptopWay(), 'the tunnel is not the way of everybody').toBe('direct');
    expect(await goes(phone.ip, 'through-1'), 'the device at its new address').toBe(true);
    proof('PBR-03', 'after a new address the device still goes through the tunnel');
  });
