// A guest and an IoT device at the Adopted AP (GUEST-04, IOT-05). Needs a client that is neither of the two routers:
// this computer's own Wi-Fi, which leaves the owner's network for some minutes (risky for that reason only).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { ON_AP, apBssidOf } from './lib/dut';
import { bytesArriving, dropClients, joinClient } from './lib/guests';
import { address, answers, bssid, goHome, leaveHome, ownMac, watchGap, wifiDevice } from './lib/laptopWifi';
import { needMode, putLab, takeLab, type Lab } from './lib/manage';
import { KINDS, makeNet, onAirAt, type Kind } from './lib/ownNet';
import { proofBoth } from './lib/proof';
import { AP, GW, dropLease, sh, ubus, waitFor } from './lib/router';
import { signIn } from './lib/ui';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let lab: Lab | undefined;
test.beforeEach(() => {
  needMode('adopt');
  lab = takeLab();
});
test.afterEach(async () => {
  await goHome();
  for (const ip of [GW, AP]) dropClients(ip);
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

/** The Wi-Fi interface of this router with this address. */
const devOf = (ip: string, mac: string) =>
  sh(ip, `grep -il '^${mac}$' /sys/class/net/phy*/address | cut -d/ -f5`).split('\n')[0]!;

test('@mutate @risky @netsapx GUEST-12 GUEST-11 A guest walks from the Gateway to the access point and back', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await signInToAp(page);
  const net = await makeNet(page, 'guest');
  const at: Record<string, string> = { [AP]: (await onAirAt(AP, net)).toLowerCase() };
  at[GW] = apBssidOf(GW, net.ssid).toLowerCase();
  expect(at[AP]).not.toBe('');
  await leaveHome('2.4 GHz', 12, { ssid: net.ssid, key: net.key, bssid: at[GW]! });
  const me = ownMac();
  try {
    // The computer may use both access points from now on.
    execFileSync('nmcli', ['con', 'modify', 'FluxHIL-roam', '802-11-wireless.bssid', '']);
    const ip = address();
    for (const [from, to] of [
      [GW, AP],
      [AP, GW]
    ] as const) {
      const target = ubus<{ value: string[] }>(to, `hostapd.${devOf(to, at[to]!)}`, 'rrm_nr_get_own').value[2]!;
      const gap = watchGap('1.1.1.1');
      await page.waitForTimeout(3000);
      ubus(from, `hostapd.${devOf(from, at[from]!)}`, 'bss_transition_request', {
        addr: me,
        disassociation_imminent: true,
        disassociation_timer: 100,
        validity_period: 200,
        abridged: true,
        neighbors: [target]
      });
      expect(await waitFor(() => bssid() === at[to], 60_000, 200), `moved to ${to}`).toBe(true);
      await page.waitForTimeout(5000);
      const { longest, answers: got } = gap.stop();
      console.log(`GUEST-12 to ${to}: longest gap ${longest.toFixed(2)} s, ${got} answers`);
      expect(got).toBeGreaterThan(10);
      expect(longest, 'the pause while moving').toBeLessThan(2);
      expect(address(), 'the same address').toBe(ip);
    }
    proofBoth('GUEST-12', 'a guest keeps its address and its connection from the Gateway to the access point and back');

    // Two guests, one at each router: the access point's own radio is the other guest, at the Gateway.
    await leaveHome('2.4 GHz', 12, { ssid: net.ssid, key: net.key, bssid: at[AP]! });
    const part = net.ip.replace(/\.\d+$/, '');
    const other = joinClient(AP, 0, 'phy0', at[GW]!, net.ssid, net.key, part);
    const mine = { dev: wifiDevice(), mac: me };
    const rx = () => Number(readFileSync(`/sys/class/net/${mine.dev}/statistics/rx_bytes`, 'utf8'));
    const start = rx();
    // The answer of `at` counts bytes on a router, so this computer's own counter is read around it.
    bytesArriving(AP, other.dev, { ...mine, dev: other.dev }, AP, part);
    expect(rx() - start, 'nothing of the guest at the Gateway arrives here').toBeLessThan(5000);
    proofBoth('GUEST-11', 'a guest at the access point and a guest at the Gateway do not reach each other');
  } finally {
    await goHome();
    dropLease(GW, me);
  }
});
