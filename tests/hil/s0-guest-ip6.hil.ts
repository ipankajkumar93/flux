// The guest network with IPv6 from the provider (GUEST-01). R2 is the provider (lib/isp6.ts) and, on 2.4 GHz, the guest.
// A packet from the guest to an address on the IPv6 internet must come back to R2 over the provider's line, so it really
// went through R1; one to this computer must never leave R1 towards the LAN.
import { expect, test } from '@playwright/test';
import { putBoth, takeBoth, type Both } from './lib/both';
import { DUT, ON_AP, PEER, apBssidOf, expectColumn } from './lib/dut';
import { dropClients, joinClient } from './lib/guests';
import { WIDE, connect6, inside, isp6Stop, myAddresses } from './lib/isp6';
import { closeLine, openLine, resetLine } from './lib/ispLine';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'the guest is on R2: Gateway row');
const FAR = '2001:db8:beef::9';
const TABLE = 'hilguest6';
let before: Both | undefined;
let start: Both | undefined;

test.beforeAll(async () => {
  test.setTimeout(600_000);
  expectColumn();
  for (const ip of [DUT, PEER]) expect(uciChanges(ip), 'start clean').toBe('');
  expect(uciGet(DUT, 'network.guest'), 'no guest network yet').toBe('');
  start = takeBoth();
  await openLine();
  before = takeBoth();
});
test.afterAll(async () => {
  test.setTimeout(900_000);
  dropClients(PEER);
  for (const ip of [DUT, PEER]) trySh(ip, `nft delete table inet ${TABLE} 2>/dev/null; true`);
  if (before) putBoth(before);
  await resetLine();
  isp6Stop();
  await closeLine();
  sh(DUT, '/etc/init.d/odhcpd restart; ifup wan6; true', 60_000);
  for (const ip of [DUT, PEER]) expect(changedConfigs(start![ip]!, configSnapshot(ip)), ip).toEqual([]);
});

/** Counts pings to one address in the memory of a router. */
const countPings = (ip: string, hook: 'prerouting' | 'postrouting', match: string) =>
  sh(
    ip,
    `nft delete table inet ${TABLE} 2>/dev/null; nft add table inet ${TABLE}; nft 'add chain inet ${TABLE} c { type filter hook ${hook} priority -300; }'; nft 'add rule inet ${TABLE} c ${match} icmpv6 type echo-request counter'`
  );
const counted = (ip: string) => Number(/packets (\d+)/.exec(sh(ip, `nft list table inet ${TABLE}`))?.[1]);

test('@mutate @guest6 GUEST-01 A guest with IPv6 from the provider: internet yes, LAN no', async ({ page }) => {
  test.setTimeout(900_000);
  await connect6(WIDE);
  const mine = () => myAddresses().find((a) => !a.old && inside(WIDE, a.address))?.address ?? '';
  expect(await waitFor(() => mine() !== '', 90_000), 'this computer has an address of the provider').toBe(true);
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await page.locator('.main').getByRole('button', { name: 'Create guest network' }).click();
  await keepChanges(page, 120_000);
  const net = uciGet(DUT, 'network.guest.ipaddr').split('.').slice(0, 3).join('.');
  const sec = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='guest'$/\\1/p"`).split(
    '\n'
  )[0]!;
  const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
  expect(await waitFor(() => apBssidOf(DUT, ssid) !== '', 90_000), 'the guest network is on air').toBe(true);
  const guest = joinClient(PEER, 0, 'phy0', apBssidOf(DUT, ssid), ssid, uciGet(DUT, `wireless.${sec}.key`), net);

  // As a phone: takes the announced address. R2 routes itself, so it must be told to listen.
  sh(
    PEER,
    `sysctl -qw net.ipv6.conf.${guest.dev}.accept_ra=2 net.ipv6.conf.${guest.dev}.accept_ra_defrtr=0; sysctl -qw net.ipv6.conf.${guest.dev}.disable_ipv6=1; sysctl -qw net.ipv6.conf.${guest.dev}.disable_ipv6=0`
  );
  const own = () =>
    sh(PEER, `ip -6 -o addr show dev ${guest.dev} scope global | awk '{print $4}' | cut -d/ -f1`)
      .split('\n')
      .find((a) => inside(WIDE, a)) ?? '';
  expect(await waitFor(() => own() !== '', 120_000, 3000), 'the guest has an address of the provider').toBe(true);
  const via = sh(DUT, "ip -6 -o addr show dev br-guest scope link | awk '{print $4}' | cut -d/ -f1");
  const ping = (to: string) =>
    sh(
      PEER,
      `ip -6 route add ${to}/128 via ${via} dev ${guest.dev}; ping -6 -c 5 -W 1 -I ${own()} ${to} >/dev/null 2>&1; ip -6 route del ${to}/128 dev ${guest.dev}; true`,
      60_000
    );

  countPings(PEER, 'prerouting', `ip6 daddr ${FAR}`);
  ping(FAR);
  expect(counted(PEER), 'the guest reaches the IPv6 internet through R1').toBeGreaterThanOrEqual(4);

  const computer = mine();
  countPings(DUT, 'postrouting', `oifname "br-lan" ip6 daddr ${computer}`);
  sh(DUT, `ping -6 -c 3 -W 1 ${computer} >/dev/null 2>&1; true`);
  const control = counted(DUT);
  expect(control, 'control: the router itself does send to this computer').toBeGreaterThanOrEqual(3);
  ping(computer);
  expect(counted(DUT) - control, 'nothing of the guest goes out to the LAN').toBe(0);
  proof('GUEST-01', 'IPv6 with an IPv6 uplink: internet yes, LAN no');
});
