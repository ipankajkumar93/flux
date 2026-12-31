// GUEST-12 (HW-161): a guest walks from one router to the other and back, with fast roaming, as on the main Wi-Fi.
// The device is this computer's own Wi-Fi (lib/laptopWifi.ts).
import { expect, test } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { putBoth, takeBoth, type Both } from './lib/both';
import { ON_AP, apBssidOf, expectColumn } from './lib/dut';
import { address, anyAccessPoint, goHome, leaveHome, ownMac, walkBothWays, wifiDevice } from './lib/laptopWifi';
import { needMode } from './lib/manage';
import { makeNet, onAirAt } from './lib/ownNet';
import { proofBoth } from './lib/proof';
import { AP, GW, dropLease, uciChanges, uciGet } from './lib/router';
import { steering } from './lib/steering';
import { signIn } from './lib/ui';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let before: Both | undefined;
test.beforeAll(() => {
  expectColumn();
  needMode('adopt');
  for (const ip of [GW, AP]) expect(uciChanges(ip), 'start clean').toBe('');
  expect(uciGet(GW, 'network.guest'), 'no guest network yet').toBe('');
  before = takeBoth();
});
test.afterAll(() => {
  test.setTimeout(300_000);
  if (before) putBoth(before);
});

test('@mutate @guestwalk GUEST-12 A guest walks between the routers with fast roaming', async ({ page }) => {
  test.setTimeout(1_500_000);
  await signIn(page, GW);
  await signInToAp(page);
  const net = await makeNet(page, 'guest');
  const at = { [GW]: apBssidOf(GW, net.ssid).toLowerCase(), [AP]: (await onAirAt(AP, net)).toLowerCase() };
  expect(at[AP], 'on the air at the access point').not.toBe('');
  steering(false);
  try {
    await leaveHome('2.4 GHz', 24, { ssid: net.ssid, key: net.key, bssid: at[GW]! });
    await anyAccessPoint();
    const ip = address();
    const reached = await walkBothWays(at, '1.1.1.1', (w) => w.fast && w.pause < 2 && address() === ip);
    expect(reached, 'reached with fast roaming, the same address and a pause below 2 s').toEqual([GW, AP].sort());
    proofBoth('GUEST-12', 'a guest keeps its address and its connection from the Gateway to the access point and back');
    proofBoth('GUEST-12', 'the other router takes the guest with fast roaming (auth_alg=ft), in both directions');
  } finally {
    const me = wifiDevice() ? ownMac() : '';
    await goHome();
    steering(true);
    if (me) dropLease(GW, me);
  }
});
