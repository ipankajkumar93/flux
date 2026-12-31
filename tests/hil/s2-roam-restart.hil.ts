// MESH-12 (HW-157): after a restart of the network service both routers still give each other the keys for fast roaming.
// OpenWrt makes the bridges again, an access point that stays keeps listening on the old one; Flux restarts its radio.
// The device is this computer's own Wi-Fi (lib/laptopWifi.ts).
import { expect, test } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { goHome, leaveHome, macOf, ownMac, walkBothWays, wifiDevice } from './lib/laptopWifi';
import { needMode } from './lib/manage';
import { proofBoth } from './lib/proof';
import { AP, GW, dropLease, sh, trySh, uciChanges, waitFor } from './lib/router';
import { steering } from './lib/steering';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
test.beforeAll(() => {
  expectColumn();
  needMode('adopt');
  for (const ip of [GW, AP]) expect(uciChanges(ip), 'start clean').toBe('');
});

/** hostapd's sockets for the keys (Ethernet types 88b7 and 890d): all of them, and those on a device that is gone. */
const sockets = (ip: string): { all: number; dead: number } => {
  const [all = 0, dead = 0] = (
    trySh(ip, `awk '$4=="890d"||$4=="88b7"{a++; if ($5==-1) d++} END{print a+0, d+0}' /proc/net/packet`) ?? '0 1'
  )
    .split(' ')
    .map(Number);
  return { all, dead };
};
const deaf = (ip: string): string[] =>
  (JSON.parse(trySh(ip, 'ucode /usr/libexec/flux/ap-revive.uc check') || '{"deaf":["?"]}') as { deaf: string[] }).deaf;
const onAir = (ip: string): boolean =>
  trySh(ip, 'cat /sys/class/net/phy0-ap0/carrier /sys/class/net/phy1-ap0/carrier')?.replace(/\s/g, '') === '11';

test('@mutate @roamrestart MESH-12 Fast roaming after a restart of the network service on each router', async () => {
  test.setTimeout(1_200_000);
  for (const ip of [AP, GW]) {
    const had = sockets(ip);
    expect(had.dead, `${ip}: whole at the start`).toBe(0);
    const bridge = sh(ip, 'cat /sys/class/net/br-lan/ifindex');
    trySh(ip, '(sleep 1; /etc/init.d/network restart) >/dev/null 2>&1 &');
    expect(
      await waitFor(
        () => ![null, '', bridge].includes(trySh(ip, 'cat /sys/class/net/br-lan/ifindex 2>/dev/null')),
        120_000,
        2000
      ),
      `${ip}: the bridge is a new one`
    ).toBe(true);
    console.log(
      `${ip} after the restart: ${JSON.stringify(sockets(ip))}, without keys: ${deaf(ip).join(' ') || 'none'}`
    );
    const whole = () => onAir(ip) && deaf(ip).length === 0 && sockets(ip).dead === 0 && sockets(ip).all === had.all;
    expect(await waitFor(whole, 180_000, 5000), `${ip}: ${JSON.stringify(sockets(ip))} ${deaf(ip).join(' ')}`).toBe(
      true
    );
  }
  expect(
    await waitFor(() => trySh(GW, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo ok', 20_000) === 'ok', 180_000, 5000),
    'the Gateway is online again'
  ).toBe(true);
  proofBoth(
    'MESH-12',
    'after a restart of the network service no access point of either router is left without the keys for fast roaming'
  );
  try {
    steering(false);
    await leaveHome('2.4 GHz', 20);
    const at = { [GW]: macOf(GW, '2.4 GHz'), [AP]: macOf(AP, '2.4 GHz') };
    const reached = await walkBothWays(at, GW, (w) => w.fast && w.pause < 2);
    expect(reached, 'reached with fast roaming and a pause below 2 s').toEqual([GW, AP].sort());
    proofBoth(
      'MESH-12',
      'a device walks in both directions with fast roaming (auth_alg=ft) and a pause below 2 seconds'
    );
  } finally {
    const me = wifiDevice() ? ownMac() : '';
    await goHome();
    steering(true);
    if (me) dropLease(GW, me);
  }
});
