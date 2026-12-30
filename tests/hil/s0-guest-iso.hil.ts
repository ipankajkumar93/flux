// Guest isolation measured with traffic (GUEST-01): guest to guest on one band and across bands, LAN to guest, guest to
// LAN and the router, IPv4 and IPv6. R2 is all guests; its own 5 GHz network is off meanwhile (one channel per radio).
import { test, expect } from '@playwright/test';
import { COLUMN, DUT, ON_AP, PEER, expectColumn } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { REACHED, bytesArriving, dropClients, joinClient } from './lib/guests';
import { proof } from './lib/proof';
import { sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';

test.skip(ON_AP, 'the clients are on R2: Gateway rows');
let before: Both;

test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  expect(uciGet(DUT, 'network.guest'), 'no guest network yet').toBe('');
  before = takeBoth();
});
test.afterAll(() => {
  dropClients(PEER);
  cleanupProbe(PEER);
  sh(PEER, `ubus call network.wireless up '{"device":"radio1"}'; sleep 15; true`, 60_000);
  putBoth(before);
  expect(
    trySh(PEER, "iw dev phy1-ap0 info | grep -c 'ssid '"),
    `R2's own 5 GHz network is back (column ${COLUMN})`
  ).toBe('1');
});

test('@mutate @giso GUEST-01 Guests reach the internet and nothing else: no other guest, no LAN, not the router', async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await page.locator('.main').getByRole('button', { name: 'Create guest network' }).click();
  await keepChanges(page, 120_000);
  const gwIp = uciGet(DUT, 'network.guest.ipaddr');
  const net = gwIp.split('.').slice(0, 3).join('.');
  const sec = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='guest'$/\\1/p"`).split(
    '\n'
  )[0]!;
  const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
  const key = uciGet(DUT, `wireless.${sec}.key`);
  const bss = () =>
    sh(DUT, `iw dev | awk '/Interface/{i=$2} /addr/{a=$2} /ssid ${ssid}$/{print i, a}'`)
      .split('\n')
      .map((l) => l.split(' '));
  expect(await waitFor(() => bss().length === 2 && bss().every((b) => b[1]), 90_000), 'on both bands').toBe(true);
  const on = (phy: string) => bss().find((b) => b[0]!.startsWith(phy))![1]!;

  // One guest first: internet yes; router, LAN and names as they should be.
  const g = probeWifi(PEER, 'phy0', ssid, key, 'psk', true, on('phy0'), '', {
    internet: '1.1.1.1',
    dns: gwIp,
    r1guest: gwIp,
    r1lan: '192.168.1.1',
    webguest: gwIp,
    weblan: '192.168.1.1',
    lanhost: '192.168.1.132'
  });
  console.log(`GUEST-01 one guest: ${JSON.stringify(g.reach)}`);
  expect(g.reach).toEqual({
    internet: true,
    dns: true,
    r1guest: false,
    r1lan: false,
    webguest: false,
    weblan: false,
    lanhost: false
  });
  proof('GUEST-01', 'a guest has internet and names, but not the LAN, the router or its admin page');

  sh(PEER, `ubus call network.wireless down '{"device":"radio1"}'; sleep 5; true`, 60_000);
  const a = joinClient(PEER, 0, 'phy0', on('phy0'), ssid, key, net);
  const b = joinClient(PEER, 1, 'phy0', on('phy0'), ssid, key, net);
  const c = joinClient(PEER, 2, 'phy1', on('phy1'), ssid, key, net);
  // Controls: the router itself reaches each guest, so a low number below really means "blocked".
  for (const x of [a, b, c])
    expect(bytesArriving(DUT, 'br-guest', x, PEER, net), `control: R1 reaches ${x.dev}`).toBeGreaterThan(REACHED);
  const got = {
    sameBand: bytesArriving(PEER, a.dev, b, PEER, net),
    '2.4 to 5 GHz': bytesArriving(PEER, a.dev, c, PEER, net),
    '5 to 2.4 GHz': bytesArriving(PEER, c.dev, a, PEER, net)
  };
  console.log(`GUEST-01 bytes from guest to guest: ${JSON.stringify(got)} (reached: over ${REACHED})`);
  // A LAN device sends to a guest through the router: R1 knows where the guest is, only its firewall is in between.
  sh(DUT, `ip neigh replace ${net}.88 lladdr ${a.mac} dev br-guest nud permanent`);
  sh(PEER, `ip route add ${net}.88/32 via 192.168.1.1`);
  const rx = () => Number(sh(PEER, `cat /sys/class/net/${a.dev}/statistics/rx_bytes`));
  let fromLan: number;
  try {
    const n = rx();
    sh(PEER, `ping -I 192.168.1.2 -c 10 -s 1000 -W 1 ${net}.88 >/dev/null 2>&1; true`, 60_000);
    fromLan = rx() - n;
  } finally {
    trySh(PEER, `ip route del ${net}.88/32 via 192.168.1.1`);
    trySh(DUT, `ip neigh del ${net}.88 dev br-guest`);
  }
  console.log(`GUEST-01 bytes from the LAN to a guest: ${fromLan}`);
  // IPv6: the link-local address of the guest bridge answers nothing, and R1's LAN address is not reached through it.
  const ll = sh(DUT, "ip -6 -o addr show dev br-guest scope link | awk '{print $4}' | cut -d/ -f1");
  const ula = sh(DUT, "ip -6 -o addr show dev br-lan scope global | awk '{print $4}' | cut -d/ -f1 | head -1");
  expect([ll.startsWith('fe80'), ula !== ''], 'R1 has IPv6 addresses to try').toEqual([true, true]);
  const v6 = sh(
    PEER,
    `ping -6 -c 3 -W 2 -I ${a.dev} ${ll} >/dev/null 2>&1 && echo router; ip -6 route add ${ula}/128 via ${ll} dev ${a.dev}; ping -6 -c 3 -W 2 -I ${a.dev} ${ula} >/dev/null 2>&1 && echo lan; ip -6 route del ${ula}/128 dev ${a.dev}; true`,
    60_000
  );
  console.log(`GUEST-01 IPv6 answers: "${v6}"`);

  expect.soft(got.sameBand, 'two guests on one band').toBeLessThan(REACHED);
  expect.soft(got['2.4 to 5 GHz'], 'a guest on 2.4 GHz reaches one on 5 GHz').toBeLessThan(REACHED);
  expect.soft(got['5 to 2.4 GHz'], 'a guest on 5 GHz reaches one on 2.4 GHz').toBeLessThan(REACHED);
  expect.soft(fromLan, 'the LAN reaches a guest').toBeLessThan(REACHED);
  expect.soft(v6, 'nothing answers over IPv6').toBe('');
  proof('GUEST-01', 'guests do not reach each other on one band');
  proof('GUEST-01', 'guests do not reach each other across bands');
  proof('GUEST-01', 'the LAN does not reach a guest');
  proof('GUEST-01', 'IPv6: the router and the LAN do not answer a guest');
});
