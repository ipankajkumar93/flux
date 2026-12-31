// MESH-13 (HW-156): a device that knows only one access point gets in, also while the other router hears it better.
// The device is this computer's own Wi-Fi (lib/laptopWifi.ts). The roaming service runs as Flux set it up.
import { expect, test } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { address, bssid, goHome, leaveHome, macOf, ownMac, wifiDevice } from './lib/laptopWifi';
import { countSince, markLog } from './lib/logMark';
import { needMode } from './lib/manage';
import { proofBoth } from './lib/proof';
import { AP, GW, dropLease, trySh, ubus, uciChanges, uciGet, waitFor } from './lib/router';
import { steering } from './lib/steering';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
test.beforeAll(() => {
  expectColumn();
  needMode('adopt');
  for (const ip of [GW, AP]) expect(uciChanges(ip), 'start clean').toBe('');
});
const running = (ip: string) => ubus<Record<string, unknown>>(ip, 'usteer', 'get_config');

test('@mutate @oneap MESH-13 A device that tries only one of the routers is let in', async () => {
  test.setTimeout(900_000);
  steering(true); // as the settings say, nothing left of an earlier test
  for (const ip of [GW, AP]) {
    expect(await waitFor(() => trySh(ip, 'ubus list usteer') === 'usteer', 30_000), `${ip}: running`).toBe(true);
    expect(uciGet(ip, 'usteer.@usteer[0].assoc_steering'), ip).toBe('0');
    const now = running(ip);
    expect([now.band_steering_threshold, now.assoc_steering], ip).toEqual([5, false]);
  }
  proofBoth('MESH-13', 'Band Steering is on and both running services refuse nobody at the door (assoc_steering off)');
  const [ssid, key] = ['ssid', 'key'].map((o) => uciGet(GW, `wireless.default_radio0.${o}`)) as [string, string];
  try {
    for (const ip of [GW, AP]) {
      const at = macOf(ip, '2.4 GHz');
      const mark = markLog(ip);
      const t0 = Date.now();
      await leaveHome('2.4 GHz', 14, { ssid, key, bssid: at });
      const seconds = (Date.now() - t0) / 1000;
      const heard = [GW, AP].map(
        (r) =>
          (/signal: (-\d+)/.exec(trySh(r, `iw dev phy0-ap0 station get ${ownMac()} 2>/dev/null`) ?? '') ?? [])[1] ?? '-'
      );
      console.log(
        `only ${ip}: in after ${seconds.toFixed(1)} s, ${address()}, heard at R1 ${heard[0]}, R2 ${heard[1]} dBm`
      );
      expect(bssid(), `on ${ip}`).toBe(at);
      expect(seconds, `connected to ${ip}`).toBeLessThan(30);
      expect(countSince(ip, mark, ownMac(), 'assoc_req_deny'), `${ip}: nobody refused`).toBe(0);
    }
    proofBoth(
      'MESH-13',
      'a device that tries only the Gateway and then only the access point is connected within 30 seconds each time'
    );
  } finally {
    const me = wifiDevice() ? ownMac() : '';
    await goHome();
    if (me) dropLease(GW, me);
  }
});
