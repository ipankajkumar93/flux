// MESH-15 (user, 2026-12-31): a walk through the house, made with the transmit power of the two routers (lib/distance.ts).
// Unlike MESH-14 nobody tells the device to move: it hears one router fade and the other come closer, and has to decide
// by itself, with the roaming service running as in everyday use.
import { expect, test } from '@playwright/test';
import { putBoth, takeBoth, type Both } from './lib/both';
import { ON_AP, expectColumn } from './lib/dut';
import { FAR, bothOf, fullPower, limitsOfBoth, oneBand, ownLimits, place, powerTimer, wander } from './lib/distance';
import { anyAccessPoint, bssid, goHome, leaveHome, ownMac, watchGap, wifiDevice, type Band } from './lib/laptopWifi';
import { countSince, markLog } from './lib/logMark';
import { needMode } from './lib/manage';
import { AP, GW, dropLease, uciChanges, waitFor } from './lib/router';

let before: Both | undefined;
test.skip(ON_AP, 'driven from the Gateway, proves both routers');
test.beforeAll(() => {
  expectColumn();
  needMode('adopt');
  for (const ip of [GW, AP]) expect(uciChanges(ip), 'start clean').toBe('');
});
test.afterAll(() => {
  test.setTimeout(300_000);
  fullPower();
  ownLimits();
  if (before) putBoth(before);
});

for (const band of ['2.4 GHz', '5 GHz'] as Band[]) {
  test(`@mutate @distance MESH-15 ${band}: from one router to the other and back, on its own`, async () => {
    test.setTimeout(1_500_000);
    powerTimer(22);
    const set = limitsOfBoth();
    if (before) putBoth(before);
    before = takeBoth();
    try {
      oneBand(band);
      await new Promise((r) => setTimeout(r, 25_000));
      expect(await waitFor(() => Object.values(bothOf(band)).every(Boolean), 60_000), 'both on the air').toBe(true);
      const at = bothOf(band);
      place({ [GW]: 0, [AP]: FAR }, band, set);
      await leaveHome(band, 20);
      await anyAccessPoint();
      let to = bssid() === at[GW] ? AP : GW;
      for (let i = 0; i < 4; i++) {
        place({ [GW]: to === GW ? FAR : 0, [AP]: to === AP ? FAR : 0 }, band, set);
        await new Promise((r) => setTimeout(r, 62_000)); // the service leaves a device alone for a minute after it came
        const mark = markLog(to);
        const gap = watchGap(GW);
        const { there, waited } = await wander(at, to, band, set);
        await new Promise((r) => setTimeout(r, 5000));
        const { longest } = gap.stop();
        const fast = countSince(to, mark, ownMac(), 'auth_alg=ft');
        console.log(
          `${band} to ${to}: ${there ? 'there' : 'NOT there'}, ${waited.toFixed(0)} s after the signal got weak, fast ${fast}, longest pause ${longest.toFixed(2)} s`
        );
        to = to === GW ? AP : GW;
      }
    } finally {
      fullPower();
      ownLimits();
      const me = wifiDevice() ? ownMac() : '';
      await goHome();
      if (me) dropLease(GW, me);
    }
  });
}
