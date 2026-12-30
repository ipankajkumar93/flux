// Guest and IoT networks of the Gateway at its Adopted AP (GUEST-04, IOT-05). They are not carried there yet (HW-101):
// the "on the air" tests fail until they are, and the page has to say so meanwhile. Clients at the access point:
// x-guest-iot-ap.
import { test, expect } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { ON_AP } from './lib/dut';
import { apName, needMode, putLab, takeLab, type Lab } from './lib/manage';
import { KINDS, makeNet, onAirAt, type Kind } from './lib/ownNet';
import { proofBoth } from './lib/proof';
import { AP, GW } from './lib/router';
import { signIn } from './lib/ui';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let lab: Lab | undefined;
test.beforeEach(() => {
  needMode('adopt');
  lab = takeLab();
});
test.afterEach(() => {
  if (lab) putLab(lab);
  lab = undefined;
});

for (const kind of ['guest', 'iot'] as Kind[]) {
  const { row, name } = KINDS[kind];
  test(`@mutate @netsap ${row} the page says where ${name} is missing`, async ({ page }) => {
    test.setTimeout(420_000);
    await signIn(page, GW);
    const net = await makeNet(page, kind);
    expect(await onAirAt(AP, net), 'not carried to the access point').toBe('');
    const note = page.locator('.main .notice').filter({ hasText: `${name} is on this router only.` });
    await expect(note).toBeVisible({ timeout: 30_000 });
    await expect(note).toContainText(`Your access points do not broadcast it: ${apName()}`);
    if (kind === 'guest')
      proofBoth('GUEST-04', 'until it is carried there, the page says that guests are only served by the Gateway');
    else
      proofBoth('IOT-05', 'until it is carried there, the page says that IoT devices are only served by the Gateway');
  });
  test(`@mutate @netsap ${row} ${name} is on the air at the access point`, async ({ page }) => {
    test.setTimeout(420_000);
    await signIn(page, GW);
    await signInToAp(page);
    const net = await makeNet(page, kind);
    expect(await onAirAt(AP, net), `${net.ssid} at the access point (HW-101)`).not.toBe('');
    if (kind === 'guest') proofBoth('GUEST-04', 'the guest network of the Gateway is on the air at the access point');
    else proofBoth('IOT-05', 'the IoT network of the Gateway is on the air at the access point');
  });
}
