// A guest and an IoT device at the Adopted AP (GUEST-04, IOT-05). Needs a client that is neither of the two routers:
// this computer's own Wi-Fi, which leaves the owner's network for some minutes (risky for that reason only).
// Until these networks are carried to access points (HW-101) both tests stop before that, and fail.
import { test, expect } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { ON_AP } from './lib/dut';
import { address, answers, bssid, goHome, leaveHome, ownMac } from './lib/laptopWifi';
import { needMode, putLab, takeLab, type Lab } from './lib/manage';
import { KINDS, makeNet, onAirAt, type Kind } from './lib/ownNet';
import { proofBoth } from './lib/proof';
import { AP, GW, dropLease, sh } from './lib/router';
import { signIn } from './lib/ui';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let lab: Lab | undefined;
test.beforeEach(() => {
  needMode('adopt');
  lab = takeLab();
});
test.afterEach(async () => {
  await goHome();
  if (lab) putLab(lab);
  lab = undefined;
});

for (const kind of ['guest', 'iot'] as Kind[]) {
  const { row, name } = KINDS[kind];
  test(`@mutate @risky @netsapx ${row} a device in ${name} at the access point`, async ({ page }) => {
    test.setTimeout(900_000);
    await signIn(page, GW);
    await signInToAp(page);
    const net = await makeNet(page, kind);
    const at = await onAirAt(AP, net);
    expect(at, `${net.ssid} is on the air at the access point (HW-101)`).not.toBe('');
    await leaveHome('2.4 GHz', 10, { ssid: net.ssid, key: net.key, bssid: at });
    const me = ownMac();
    try {
      expect(bssid(), 'joined at the access point').toBe(at.toLowerCase());
      expect(address().split('.').slice(0, 3)).toEqual(net.ip.split('.').slice(0, 3));
      expect(
        sh(GW, `grep -ic '^[0-9]* ${me} ${address()} ' /tmp/dhcp.leases || true`),
        'the lease is the Gateway’s'
      ).toBe('1');
      if (kind === 'guest') proofBoth('GUEST-04', 'a guest at the access point gets a guest address from the Gateway');
      else proofBoth('IOT-05', 'an IoT device at the access point gets an IoT address from the Gateway');
      if (kind === 'guest') expect(answers('1.1.1.1'), 'the internet').toBe(true);
      // The access point is also a device of the LAN: its LAN address stands for one.
      for (const ip of [GW, AP]) expect(answers(ip), `${ip} on the LAN`).toBe(false);
      expect(answers(net.ip), 'the router in this network').toBe(false);
      if (kind === 'guest')
        proofBoth('GUEST-04', 'a guest at the access point has internet, but not the LAN or a router');
      else proofBoth('IOT-05', 'an IoT device at the access point reaches neither the LAN nor a router');
    } finally {
      await goHome();
      dropLease(GW, me);
    }
  });
}
