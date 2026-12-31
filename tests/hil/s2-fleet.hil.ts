// S2-F: Devices, ports and Config Health of the Gateway with its access point: every client once and under the right
// router, the ports of both as their kernels say, one health card for each. A client is held on each router.
import { expect, test, type Page } from '@playwright/test';
import { stationsOf } from './lib/apClient';
import { signInToAp } from './lib/apSignIn';
import { ON_AP, apBssidOf } from './lib/dut';
import { proofBoth } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, mainWifi, sh, uciGet } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { station, type Station } from './lib/station';

test.skip(ON_AP, 'driven from the Gateway');
const main = (page: Page) => page.locator('.main');
const MACS = { [GW]: '02:48:49:4c:00:41', [AP]: '02:48:49:4c:00:42' };
const host = (ip: string) => uciGet(ip, 'system.@system[0].hostname');

test('@mutate @fleet S2-F clients, ports and health across both routers', async ({ page }) => {
  test.setTimeout(900_000);
  const before = { [GW]: configSnapshot(GW), [AP]: configSnapshot(AP) };
  let guest: Station | undefined;
  try {
    await signIn(page, GW);
    await signInToAp(page);
    const rows = main(page)
      .locator('tbody tr')
      .filter({ hasText: /([0-9A-F]{2}:){5}[0-9A-F]{2}/i });
    const row = (mac: string) => rows.filter({ hasText: new RegExp(mac, 'i') });
    const nodes = main(page).getByRole('group', { name: 'Filter by AP / Node' });
    const pills = { [GW]: /^Gateway/, [AP]: new RegExp(`^${host(AP).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\d+$`) };
    // One after the other: the 2.4 GHz radio of each router is the client of the other one.
    for (const [at, on] of [
      [GW, AP],
      [AP, GW]
    ] as const) {
      await guest?.leave();
      const sec = mainWifi(at, 'radio0');
      const ssid = uciGet(at, `${sec}.ssid`);
      const mac = MACS[at]!;
      guest = await station({
        on,
        ssid,
        key: uciGet(at, `${sec}.key`),
        bssid: apBssidOf(at, ssid),
        leaseFrom: GW,
        gateway: GW,
        behind: on === GW,
        mac
      });
      // The name a phone would send; only the Gateway's lease list knows it.
      sh(
        GW,
        `awk '$2=="${mac}"{$4="hil-guest"}1' /tmp/dhcp.leases > /tmp/hil.leases && cat /tmp/hil.leases > /tmp/dhcp.leases; rm -f /tmp/hil.leases`
      );
      await openRoute(page, 'overview');
      await openRoute(page, 'devices');
      await expect(async () => {
        await main(page).getByRole('button', { name: 'Refresh' }).first().click();
        await expect(row(mac)).toHaveCount(1, { timeout: 5000 });
        for (const m of [...stationsOf(GW), ...stationsOf(AP)])
          await expect(row(m), m).toHaveCount(1, { timeout: 3000 });
      }).toPass({ timeout: 120_000 });
      for (const ip of [GW, AP]) {
        const pill = nodes.getByRole('button', { name: pills[ip]! });
        await pill.click();
        await expect(row(mac), `under ${ip}`).toHaveCount(ip === at ? 1 : 0);
        for (const m of stationsOf(ip)) await expect(row(m), `${m} under ${ip}`).toHaveCount(1);
        await pill.click();
      }
    }
    proofBoth('S2-F', 'each Wi-Fi client is listed once, under the router that has it');
    await expect(row(MACS[AP]!)).toContainText(guest!.ip);
    await expect(row(MACS[AP]!)).toContainText('hil-guest');
    expect(sh(AP, 'cat /tmp/dhcp.leases 2>/dev/null; true'), 'the access point itself does not know it').not.toContain(
      'hil-guest'
    );
    proofBoth('S2-F', "a client of the access point shows its address and name from the Gateway's leases");

    await openRoute(page, 'overview');
    const panel = main(page)
      .locator('.panel')
      .filter({ has: page.getByRole('heading', { name: /^Physical Ports/ }) });
    for (const ip of [GW, AP]) {
      if (ip === AP) await panel.getByRole('button', { name: 'Next router' }).click();
      if (ip === AP) await expect(panel.getByRole('heading')).toContainText(host(AP), { timeout: 30_000 });
      const ports = sh(
        ip,
        'for p in $(jsonfilter -i /etc/board.json -e "@.network.lan.ports[*]" -e "@.network.wan.device" 2>/dev/null); do echo "$p $(cat /sys/class/net/$p/carrier 2>/dev/null || echo 0) $(cat /sys/class/net/$p/speed 2>/dev/null || echo -1)"; done'
      )
        .split('\n')
        .map((l) => l.split(' '));
      const up = ports.filter((p) => p[1] === '1');
      expect(up.length, `${ip} has a cable`).toBeGreaterThan(0);
      await expect(panel.locator('.cnt-pill')).toHaveText(`${up.length} / ${ports.length}`, { timeout: 30_000 });
      const text = (await panel.innerText()).replace(/\s+/g, ' ');
      const words = { '2500': /2\.5 ?G/gi, '1000': /\b1 ?G/gi, '100': /\b100 ?M/gi, '10': /\b10 ?M/gi } as Record<
        string,
        RegExp
      >;
      for (const speed of new Set(up.map((p) => p[2]!)))
        expect((text.match(words[speed]!) ?? []).length, `${ip}: ports with ${speed} Mbit/s`).toBeGreaterThanOrEqual(
          up.filter((p) => p[2] === speed).length
        );
    }
    proofBoth('S2-F', 'the ports of both routers show the link and speed the kernel reports');

    await openRoute(page, 'config-health');
    const card = (ip: string) =>
      main(page)
        .locator('.panel')
        .filter({ has: page.locator('.panel-h .mono.hint', { hasText: ip }) });
    for (const ip of [GW, AP]) {
      await expect(card(ip), ip).toHaveCount(1, { timeout: 120_000 });
      await expect(card(ip)).toContainText(host(ip));
      await expect(card(ip).locator('h2 .cnt-pill'), 'it was checked').toHaveText(/^\d+$/, { timeout: 120_000 });
    }
    await expect(
      main(page)
        .locator('.panel')
        .filter({ has: page.locator('h2 .cnt-pill') })
        .filter({ has: page.locator('.panel-h .mono.hint') })
    ).toHaveCount(2);
    proofBoth('S2-F', 'Config Health has one card for each router');
  } finally {
    await guest?.leave();
  }
  for (const ip of [GW, AP]) expect(changedConfigs(before[ip]!, configSnapshot(ip)), ip).toEqual([]);
});

test('@mutate @fleet S2-F a phone behind the access point is not "Wired" without signing in there', async ({
  page
}) => {
  test.setTimeout(300_000);
  const sec = mainWifi(AP, 'radio0');
  const ssid = uciGet(AP, `${sec}.ssid`);
  const mac = MACS[AP]!;
  const phone = await station({
    on: GW,
    ssid,
    key: uciGet(AP, `${sec}.key`),
    bssid: apBssidOf(AP, ssid),
    leaseFrom: GW,
    gateway: GW,
    behind: true,
    mac
  });
  try {
    expect(stationsOf(AP).map((m) => m.toLowerCase())).toContain(mac);
    await signIn(page, GW);
    // Every sign-in to an access point fails here, so that the Gateway only has what it knows itself.
    await page.route('**/ubus', async (route) => {
      const body = route.request().postData() ?? '';
      if (body.includes('"flux.ap"')) return route.abort();
      return route.continue();
    });
    await page.reload();
    await openRoute(page, 'devices');
    const row = main(page)
      .locator('tbody tr')
      .filter({ hasText: new RegExp(mac, 'i') });
    await expect(async () => {
      await main(page).getByRole('button', { name: 'Refresh' }).first().click();
      await expect(row).toContainText('2.4 GHz', { timeout: 5000 });
    }).toPass({ timeout: 90_000 });
    await expect(row).toContainText(host(AP));
    await expect(row).not.toContainText('Wired');
    await expect(main(page), 'nobody is signed in to the access point').toContainText(/sign in/i);
    proofBoth(
      'S2-F',
      "a phone on the access point's Wi-Fi never reads Wired on the Gateway, also while nobody is signed in to the access point"
    );
  } finally {
    await phone.leave();
  }
});
