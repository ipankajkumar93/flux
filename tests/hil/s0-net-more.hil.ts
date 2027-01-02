// Local Network and Doctor on the Gateway, with real clients and a real second DNS server on R2.
// DNS-01 | DNS-03 | DNS-05 | ROUTE-01 | ROUTE-02 | ROUTE-03 | LAN-05. Each row starts from and returns to the owner's settings.
import { test, expect, type Page } from '@playwright/test';
import { askDhcp, askerMac } from './lib/dhcpAsk';
import { COLUMN, DUT, ON_AP, PEER, expectColumn, rowId, uplinkOf } from './lib/dut';
import { joinLan } from './lib/lanDevice';
import {
  changedConfigs,
  configSnapshot,
  dropLease,
  restoreConfigs,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { clickIfShown, keepChanges, openRoute, pickTab, signIn } from './lib/ui';
import { expectRefused } from './lib/refused';
import { cleanupProbe, probeWifi } from './lib/wifiClient';
import { proof } from './lib/proof';

// The DNS rows also run on a Monitored AP, whose own dnsmasq is asked there. On an Adopted AP DNS is managed by the Gateway.
const dnsOnly = () => test.skip(COLUMN === 'adopted', 'DNS is managed by the Gateway there');
const gwOnly = () => test.skip(ON_AP, 'Gateway row');

const main = (page: Page) => page.locator('.main');
let before: Record<string, string> = {};
test.beforeAll(() => expectColumn());
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(() => {
  const left = restoreConfigs(DUT, before);
  if (left.length) console.log(`net-more: ${left.join(', ')} put back`);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});

/** The IPv4 answer of R1's own DNS server, '' when it gives none. */
const resolve = (name: string, from = DUT, server = '127.0.0.1') =>
  trySh(from, `nslookup -type=a ${name} ${server} 2>/dev/null | sed -n '/^Name/,$s/^Address[^:]*: *//p' | head -1`) ??
  '';

async function openDns(page: Page) {
  await openRoute(page, 'local-network');
  await pickTab(page, 'DNS & Local Names').click();
  await expect(main(page).getByRole('button', { name: 'Save DNS' })).toBeVisible({ timeout: 20_000 });
  await main(page)
    .locator('details.adv')
    .evaluateAll((els) => els.forEach((d) => ((d as HTMLDetailsElement).open = true)));
}
async function saveDns(page: Page) {
  await main(page).getByRole('button', { name: 'Save DNS' }).click();
  await clickIfShown(
    page.locator('[role="dialog"][aria-labelledby="ca-title"]').getByRole('button', { name: /Keep/ }),
    8000
  );
  await expect(page.locator('.toast').filter({ hasText: 'DNS settings saved' }).first()).toBeVisible({
    timeout: 60_000
  });
  expect(await waitFor(() => uciChanges(DUT) === '', 20_000)).toBe(true);
}

test(`@mutate @netmore ${rowId('DNS-01')} A device answers to its name, short and with the local domain, from the router and from another device`, async ({
  page
}) => {
  dnsOnly();
  test.setTimeout(240_000);
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await pickTab(page, 'DNS & Local Names').click();
  const card = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('button', { name: 'Add hostname' }) });
  // The other router, never this computer: a computer takes over the name its address has (2026-12-29 to 31).
  await card.getByRole('textbox', { name: 'Hostname' }).fill('hilbox');
  await card.getByRole('textbox', { name: 'IP address' }).fill(PEER);
  await card.getByRole('button', { name: 'Add hostname' }).click();
  await clickIfShown(
    page.locator('[role="dialog"][aria-labelledby="ca-title"]').getByRole('button', { name: /Keep/ }),
    15_000
  );
  const suffix = uciGet(DUT, 'dhcp.@dnsmasq[0].domain') || 'lan';
  expect(await waitFor(() => resolve(`hilbox.${suffix}`) === PEER, 30_000), `hilbox.${suffix}`).toBe(true);
  expect(resolve(`hilbox.${suffix}`, PEER, DUT), 'asked by another device').toBe(PEER);
  expect(trySh(PEER, `nslookup hilbox ${DUT} 2>/dev/null | grep -c '${PEER}$'`), 'the short name').toMatch(/^[1-9]/);
  proof('DNS-01', 'a name answers short and with the local suffix, from the router and from another device');
  expect(trySh(DUT, `ping -c1 -W2 hilbox.${suffix} >/dev/null && echo ok`), 'ping by name').toBe('ok');
  proof('DNS-01', 'ping by name works');
  // The laptop's own lease name, when it sent one.
  const lease = sh(DUT, `awk '$3 == "192.168.1.132" { print $4 }' /tmp/dhcp.leases`);
  if (lease && lease !== '*')
    expect(resolve(`${lease}.${suffix}`, PEER, DUT), `lease name ${lease}`).toBe('192.168.1.132');
  console.log(`DNS-01 lease name: ${lease || '(none)'}`);
  if (!ON_AP) {
    // A device that says its name when it asks for an address.
    const o = askDhcp({ name: 'hil-named', keep: true });
    expect(o?.server).toBe(DUT);
    try {
      expect(await waitFor(() => resolve(`hil-named.${suffix}`, PEER, DUT) === o!.ip, 20_000), 'its name answers').toBe(
        true
      );
      proof('DNS-01', "a device's own DHCP name answers");
    } finally {
      dropLease(DUT, askerMac());
    }
  }
});

test(`@mutate @netmore ${rowId('DNS-03')} A public name with a private address: blocked by rebind protection, let through once its domain is allowed`, async ({
  page
}) => {
  dnsOnly();
  test.setTimeout(300_000);
  const NAME = 'nas.hil-rebind.example';
  // R2 plays the public DNS server for one made-up domain.
  sh(
    PEER,
    `dnsmasq -C /dev/null --port=5353 --listen-address=${PEER} --bind-interfaces --no-resolv --no-hosts --pid-file=/tmp/hil-dns.pid --address=/hil-rebind.example/192.168.1.50 --address=/hil-other.example/192.168.1.51`
  );
  try {
    expect(
      trySh(DUT, `nslookup -port=5353 ${NAME} ${PEER} 2>/dev/null | grep -c 192.168.1.50`),
      'control: the server answers'
    ).toBe('1');
    sh(
      DUT,
      `uci add_list dhcp.@dnsmasq[0].server='/hil-rebind.example/${PEER}#5353'; uci add_list dhcp.@dnsmasq[0].server='/hil-other.example/${PEER}#5353'; uci commit dhcp; /etc/init.d/dnsmasq restart; sleep 2`
    );
    expect(resolve(NAME), 'blocked while protection is on').toBe('');
    expect(sh(DUT, `logread | grep -c 'DNS-rebind attack detected: ${NAME}' || true`), 'dnsmasq names it').not.toBe(
      '0'
    );
    proof('DNS-03', 'a public name with a private address is blocked while the protection is on');
    await signIn(page, DUT);
    await openDns(page);
    // One domain is let through, the protection stays on for everything else (HW-77).
    const box = main(page).getByRole('checkbox', { name: 'DNS rebind protection' });
    await expect(box).toBeChecked();
    const allowed = main(page).getByRole('textbox', { name: 'Allowed domains' });
    await allowed.fill('hil-rebind.example');
    await allowed.press('Enter');
    await saveDns(page);
    expect(sh(DUT, 'uci get dhcp.@dnsmasq[0].rebind_domain')).toBe('hil-rebind.example');
    expect(await waitFor(() => resolve(NAME) === '192.168.1.50', 20_000), 'the allowed domain resolves').toBe(true);
    proof('DNS-03', 'the allowed domain resolves');
    expect(uciGet(DUT, 'dhcp.@dnsmasq[0].rebind_protection'), 'still on').not.toBe('0');
    expect(resolve('nas.hil-other.example'), 'another domain stays blocked').toBe('');
    proof('DNS-03', 'another domain stays blocked and the protection stays on');
    await openDns(page);
    await main(page).getByRole('button', { name: 'Remove hil-rebind.example' }).click();
    await saveDns(page);
    expect(await waitFor(() => resolve(NAME) === '', 20_000), 'blocked again').toBe(true);
    proof('DNS-03', 'taken out of the list: blocked again');
  } finally {
    trySh(PEER, 'kill $(cat /tmp/hil-dns.pid); rm -f /tmp/hil-dns.pid; true');
  }
});

test(`@mutate @netmore ${rowId('DNS-05')} Upstream DNS dead: the internet itself works, and the Doctor says it is DNS`, async ({
  page
}) => {
  dnsOnly();
  test.setTimeout(400_000);
  await signIn(page, DUT);
  await openDns(page);
  await main(page).getByRole('button', { name: 'Custom', exact: true }).click();
  const box = main(page).getByRole('textbox', { name: 'Custom DNS forwarders' });
  await box.fill('192.0.2.1');
  await box.press('Enter');
  await saveDns(page);
  expect(sh(DUT, 'uci -q get dhcp.@dnsmasq[0].server')).toBe('192.0.2.1');
  // Custom servers keep the provider's as a fallback (C-11), so names still resolve: take that away as well.
  sh(DUT, "uci set dhcp.@dnsmasq[0].noresolv='1'; uci commit dhcp; /etc/init.d/dnsmasq restart; sleep 2");
  expect(await waitFor(() => resolve('openwrt.org') === '', 20_000), 'names do not resolve').toBe(true);
  expect(trySh(DUT, 'ping -c1 -W3 1.1.1.1 >/dev/null && echo ok'), 'the line itself works').toBe('ok');
  proof('DNS-05', 'names do not resolve while the line works');
  await openRoute(page, 'network-doctor');
  const run = main(page).getByRole('button', { name: 'Re-run', exact: true });
  await expect(run).toBeEnabled({ timeout: 60_000 });
  await run.click();
  await page.waitForTimeout(1000);
  await expect(run).toBeEnabled({ timeout: 60_000 });
  const rows = (await main(page).locator('.doc-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 140));
  console.log(`DNS-05 Doctor: ${rows.join(' | ')}`);
  expect(
    rows.some((r) => /DNS|names?.{0,30}(resolve|look)/i.test(r) && !/^\s*(OK|Good)/i.test(r)),
    'the Doctor names DNS as the fault'
  ).toBe(true);
  proof('DNS-05', 'the Network Doctor names DNS as the fault, not the internet');
  restoreConfigs(DUT, before);
  expect(await waitFor(() => resolve('openwrt.org') !== '', 30_000), 'names resolve again').toBe(true);
  await run.click();
  await page.waitForTimeout(1000);
  await expect(run).toBeEnabled({ timeout: 60_000 });
  await expect(main(page)).not.toContainText('Names do not resolve (DNS).');
  proof('DNS-05', 'back to working servers: the finding goes');
});

async function addRoute(page: Page, target: string, gateway: string) {
  await openRoute(page, 'local-network');
  await pickTab(page, 'Ports & Routes').click();
  await main(page).getByRole('combobox', { name: 'Route interface' }).selectOption('lan');
  await main(page).getByRole('textbox', { name: 'Target network' }).fill(target);
  await main(page).getByRole('textbox', { name: 'Subnet mask' }).fill('255.255.255.0');
  await main(page).getByRole('textbox', { name: 'Gateway', exact: true }).fill(gateway);
  await main(page).getByRole('button', { name: 'Add route', exact: true }).click();
}

test(`@mutate @netmore ${rowId('ROUTE-01')} Route to the network behind R2: both ways, forwarded for the LAN, and still there after a network restart`, async ({
  page
}) => {
  gwOnly();
  test.setTimeout(600_000);
  sh(PEER, 'ip addr replace 10.20.0.1/32 dev lo');
  try {
    expect(trySh(DUT, 'ping -c1 -W2 10.20.0.1 >/dev/null && echo ok'), 'not reachable before').not.toBe('ok');
    await signIn(page, DUT);
    await addRoute(page, '10.20.0.0', PEER);
    await keepChanges(page, 120_000);
    const there = () => trySh(DUT, 'ping -c1 -W2 -I br-lan 10.20.0.1 >/dev/null && echo ok') === 'ok';
    expect(await waitFor(there, 20_000), 'R1 to the far network').toBe(true);
    expect(trySh(PEER, `ping -c1 -W2 -I 10.20.0.1 ${DUT} >/dev/null && echo ok`), 'the far network to R1').toBe('ok');
    // A LAN device goes in and out on br-lan: the zone must forward to itself.
    const chain = sh(DUT, 'nft list chain inet fw4 forward_lan');
    expect(chain, 'LAN to LAN is forwarded').toMatch(/accept_to_lan/);
    const dev = await joinLan();
    try {
      // R2 is the far side, and the device is on R2's radio: packets for a neighbour of the far address must come in on R2's cable.
      sh(
        PEER,
        'nft "add table inet hil_far; add chain inet hil_far in { type filter hook prerouting priority -310; }; add rule inet hil_far in iifname br-lan ip daddr 10.20.0.9 counter"'
      );
      trySh(PEER, `ping -c5 -W1 -I ${dev.ip} 10.20.0.9 >/dev/null 2>&1`);
      const n = Number(/counter packets (\d+)/.exec(sh(PEER, 'nft list chain inet hil_far in'))?.[1]);
      expect(n, 'packets of a LAN device that R1 sent on to R2').toBeGreaterThanOrEqual(4);
    } finally {
      trySh(PEER, 'nft delete table inet hil_far');
      await dev.stop();
    }
    proof('ROUTE-01', 'both ways: this router and a LAN device reach the far network');
    proof('ROUTE-01', 'the LAN zone forwards it');
    trySh(DUT, '(/etc/init.d/network restart >/dev/null 2>&1 &)');
    await page.waitForTimeout(15_000);
    expect(await waitFor(() => there(), 90_000), 'after a network restart').toBe(true);
    proof('ROUTE-01', 'still there after a network restart');
    expect(
      await waitFor(() => trySh(DUT, 'ping -c1 -W3 1.1.1.1 >/dev/null && echo ok') === 'ok', 90_000),
      'uplink back'
    ).toBe(true);
  } finally {
    trySh(PEER, 'ip addr del 10.20.0.1/32 dev lo; true');
  }
});

test(`@mutate @netmore ${rowId('ROUTE-03')} The same target twice: the second route is refused and the first one named`, async ({
  page
}) => {
  gwOnly();
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await addRoute(page, '10.21.0.0', PEER);
  await keepChanges(page, 120_000);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
  const one = configSnapshot(DUT);
  await addRoute(page, '10.21.0.0', '192.168.1.132');
  await page.waitForTimeout(4000);
  const said = (await page.locator('.toast').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
  const wrote = changedConfigs(one, configSnapshot(DUT));
  const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  if (await dlg.isVisible()) await dlg.getByRole('button', { name: /^Revert/ }).click();
  console.log(`ROUTE-03 second route: wrote ${wrote.join(', ') || 'nothing'}; page said "${said}"`);
  expect(wrote, 'nothing written').toEqual([]);
  expect(said, 'the reason names the target').toMatch(/10\.21\.0\.0/);
  expect(said).toContain(PEER);
  expect(said).toContain('"lan"');
  proof('ROUTE-03', 'the second route to a target is refused and names gateway and interface of the first');
  expect(uciChanges(DUT)).toBe('');
  proof('ROUTE-03', 'network unchanged');
  await main(page).getByRole('button', { name: 'Remove route 10.21.0.0', exact: true }).click();
  await keepChanges(page, 120_000);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
  await addRoute(page, '10.21.0.0', '192.168.1.132');
  await keepChanges(page, 120_000);
  expect(
    await waitFor(() => /via 192\.168\.1\.132/.test(trySh(DUT, 'ip -4 route show 10.21.0.0/24') ?? ''), 20_000),
    'the second one runs'
  ).toBe(true);
  proof('ROUTE-03', 'after removing the first the second is accepted');
});

async function setPool(page: Page, from: string, to: string) {
  await main(page)
    .getByRole('textbox', { name: /DHCP pool From/ })
    .fill(from);
  await main(page)
    .getByRole('textbox', { name: /DHCP pool To/ })
    .fill(to);
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: /Apply with rollback|Apply anyway|Continue/ }));
  await keepChanges(page, 120_000);
}

test(`@mutate @netmore ${rowId('LAN-05')} Address pool of two: the third device gets no address, and the log or the Doctor names it`, async ({
  page
}) => {
  gwOnly();
  test.setTimeout(700_000);
  const macs = ['02:00:5e:aa:00:01', '02:00:5e:aa:00:02', '02:00:5e:aa:00:03'];
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await setPool(page, '90', '91');
  expect([uciGet(DUT, 'dhcp.lan.start'), uciGet(DUT, 'dhcp.lan.limit')]).toEqual(['90', '2']);
  const sec = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='lan'$/\\1/p"`)
    .split('\n')
    .find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0')!;
  const bssid = sh(DUT, `cat /sys/class/net/phy0-ap0/address`);
  const join = (m: string) => {
    const j = probeWifi(
      PEER,
      'phy0',
      uciGet(DUT, `wireless.${sec}.ssid`),
      uciGet(DUT, `wireless.${sec}.key`),
      'psk',
      true,
      bssid,
      m
    );
    expect(j.joined, j.detail).toBe(true);
    return j.lease;
  };
  try {
    const leases = macs.map(join);
    console.log(`LAN-05 leases: ${leases.map((l) => l || '(none)').join(' ')}`);
    expect(leases.slice(0, 2).sort()).toEqual(['192.168.1.90', '192.168.1.91']);
    expect(leases[2], 'the third device').toBe('');
    proof('LAN-05', 'pool of two: the third device gets no address');
    expect(sh(DUT, "logread | grep -c 'no address available' || true"), 'dnsmasq names it').not.toBe('0');
    await openRoute(page, 'system-log');
    await expect(main(page), 'the owner can find it in the log page').toContainText('no address available', {
      timeout: 30_000
    });
    proof('LAN-05', 'the system log names it and the log page shows it');
    const again = join(macs[0]!);
    expect(again, 'the first device asks once more').toBe(leases[0]);
    proof('LAN-05', 'a device that already has an address keeps it');
    await openRoute(page, 'local-network');
    await setPool(page, '90', '95');
    expect(join(macs[2]!), 'the third device').toMatch(/^192\.168\.1\.9[0-5]$/);
    proof('LAN-05', 'a wider pool: the third device gets an address');
  } finally {
    cleanupProbe(PEER);
    for (const m of macs) dropLease(DUT, m);
  }
});

test('@mutate @netmore ROUTE-02 Routes that cannot work or would cut the router off are refused', async ({ page }) => {
  gwOnly();
  test.setTimeout(400_000);
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await pickTab(page, 'Ports & Routes').click();
  const fill = async (target: string, mask: string, gateway: string) => {
    await main(page).getByRole('combobox', { name: 'Route interface' }).selectOption('lan');
    await main(page).getByRole('textbox', { name: 'Target network' }).fill(target);
    await main(page).getByRole('textbox', { name: 'Subnet mask' }).fill(mask);
    await main(page).getByRole('textbox', { name: 'Gateway', exact: true }).fill(gateway);
    await main(page).getByRole('button', { name: 'Add route', exact: true }).click();
  };
  const C24 = '255.255.255.0';
  const own = uplinkOf(DUT).address.replace(/\d+$/, '0');
  await expectRefused(
    page,
    before,
    ['10.99.0.1', '192.168.1.255'],
    (gw) => fill('10.23.0.0', C24, gw),
    undefined,
    /not on the network of "lan"/
  );
  proof('ROUTE-02', 'a gateway that is not on the chosen network is refused and named');
  await expectRefused(page, before, [DUT], (gw) => fill('10.23.0.0', C24, gw));
  proof('ROUTE-02', "the router's own address as gateway is refused");
  await expectRefused(page, before, ['192.168.1.0', own], (t) => fill(t, C24, PEER), undefined, /already connected/);
  proof('ROUTE-02', 'a network this router is on is refused');
  await expectRefused(page, before, ['0.0.0.0'], (t) => fill(t, '0.0.0.0', PEER));
  expect(trySh(DUT, 'ping -c1 -W3 1.1.1.1 >/dev/null && echo ok'), 'the way to the internet stays').toBe('ok');
  proof('ROUTE-02', 'a default route is refused: the way to the internet stays');

  await fill('10.23.0.77', C24, PEER);
  await expect(page.locator('.toast').filter({ hasText: 'Route saved as network 10.23.0.0' }).first()).toBeVisible({
    timeout: 30_000
  });
  await keepChanges(page, 120_000);
  expect(sh(DUT, 'uci show network | grep -c "target=\'10.23.0.0\'"')).toBe('1');
  expect(await waitFor(() => (trySh(DUT, 'ip -4 route show 10.23.0.0/24') ?? '') !== '', 20_000), 'in the kernel').toBe(
    true
  );
  proof('ROUTE-02', 'a host address with a mask is stored as its network, and the page says so');
});

test('@mutate @netmore ROUTE-02 An IPv6 target is refused with the reason', async ({ page }) => {
  gwOnly();
  test.setTimeout(120_000);
  await signIn(page, DUT);
  await addRoute(page, 'fd48:11::', PEER);
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /IPv6|IPv4/ })
      .first(),
    'the message says that only IPv4 works'
  ).toBeVisible({ timeout: 10_000 });
  expect(changedConfigs(before, configSnapshot(DUT))).toEqual([]);
  proof('ROUTE-02', 'an IPv6 target is refused with a message that says why');
});
