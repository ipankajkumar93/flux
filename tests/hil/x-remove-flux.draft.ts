// LIFE-04: Flux is removed by the command of the README, first from the access point, then from the Gateway, both in a
// mesh. Everything else goes on working. lib/rescue.ts puts every file back (HIL_RESCUE=1 … --grep @rescue if cut off).
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { joinAp, dropApDevice } from './lib/apDevice';
import { askDhcp } from './lib/dhcpAsk';
import { diffFlat, uciFlat } from './lib/diff';
import { ON_AP, apBssidOf, expectColumn } from './lib/dut';
import { laptopBehindGateway, laptopOnline } from './lib/outside';
import { proofBoth } from './lib/proof';
import { hasInternet, installedNames, rebuild, takeRescue } from './lib/rescue';
import { AP, GW, mainWifi, runningAps, sh, trySh, ubus, uciGet, waitFor } from './lib/router';
import { station, type Station } from './lib/station';
import { openRoute, signIn } from './lib/ui';

test.beforeAll(expectColumn);
test.skip(ON_AP, 'one run removes it from both');
/** Installed for Flux only; apk takes them along. */
const HELPERS = ['etherwake', 'umdns', 'usteer', 'ucode-mod-uclient'];
const REMOVE = 'apk del flux flux-full flux-mesh';

function removeFlux(ip: string): void {
  const plan = sh(ip, 'apk del --simulate flux flux-full flux-mesh 2>&1');
  const names = [...plan.matchAll(/Purging (\S+) /g)].map((m) => m[1]!);
  expect(
    names.filter((n) => !/^flux(-full|-mesh)?$/.test(n) && !HELPERS.includes(n)),
    plan
  ).toEqual([]);
  expect(names).toContain('flux');
  sh(ip, `${REMOVE} 2>&1 | tail -3`, 180_000);
  expect(
    installedNames(ip).filter((n) => n.startsWith('flux')),
    'no package of Flux'
  ).toEqual([]);
}

/** Nothing of Flux runs or starts any more, and nobody else's settings changed. */
function checkGone(ip: string, before: Map<string, string>): void {
  const none = (what: string, cmd: string) => expect(sh(ip, `${cmd} 2>/dev/null; true`), `${ip}: ${what}`).toBe('');
  none('cron lines', 'grep -i flux /etc/crontabs/root');
  none(
    'start-up scripts',
    'ls -d /etc/init.d/*flux* /etc/rc.d/*flux* /etc/hotplug.d/*/*flux* /etc/uci-defaults/*flux*'
  );
  none('firewall include', 'uci -q get firewall.flux_fw');
  none('live firewall table', 'nft list tables | grep flux');
  none('rpcd methods', "ubus list | grep '^flux'");
  none('programs', 'ls -d /usr/libexec/flux /usr/libexec/rpcd/flux.* /www/flux /usr/share/rpcd/acl.d/flux*');
  none('running programs', "ps w | grep '[/]flux/'");
  const d = diffFlat(before, uciFlat(ip));
  const rest = [...d.added, ...d.removed, ...d.changed].filter(
    (l) => !/^(flux\.|firewall\.flux_fw|uhttpd\.main\.(index_page|redirect_https)|umdns\.|usteer\.|etherwake\.)/.test(l)
  );
  expect(
    rest.map((l) => l.split(/[=:]/)[0]),
    `${ip}: settings of others`
  ).toEqual([]);
}

/** The README says what is removed; whatever stays must be named there. */
function checkLeftovers(ip: string): void {
  const readme = readFileSync('README.md', 'utf8');
  const rest = sh(ip, 'ls -A /etc/flux 2>/dev/null; true').split('\n').filter(Boolean);
  console.log(`LIFE-04 ${ip} keeps in /etc/flux: ${rest.join(' ') || 'nothing'}`);
  expect
    .soft(
      rest.filter((f) => !readme.includes(`/etc/flux/${f}`)),
      `${ip}: stays without being documented`
    )
    .toEqual([]);
}

test('@mutate @risky @removeflux LIFE-04 Flux removed from the access point and from the Gateway', async ({
  browser
}) => {
  test.setTimeout(3_600_000);
  expect(hasInternet(GW), 'internet, to install it again').toBe(true);
  const page = async (ip: string) => {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const p = await ctx.newPage();
    await signIn(p, ip);
    return p;
  };
  for (const ip of [AP, GW]) {
    const kept = takeRescue(ip);
    const settings = uciFlat(ip);
    const address = uciGet(ip, 'network.lan.ipaddr');
    try {
      removeFlux(ip);
      expect(await waitFor(() => runningAps(ip) === kept.aps, 60_000), 'the same networks on air').toBe(true);
      expect(uciGet(ip, 'network.lan.ipaddr')).toBe(address);
      if (ip === AP) {
        const device = await joinAp('02:48:49:4c:04:01', 300);
        try {
          expect(await waitFor(() => device.online(), 60_000), 'a Wi-Fi client has internet').toBe(true);
          expect(hasInternet(AP), 'the access point too').toBe(true);
        } finally {
          await device.stop();
          dropApDevice();
        }
      } else {
        expect(hasInternet(GW)).toBe(true);
        expect(askDhcp()?.router, 'DHCP answers').toBe(GW);
        let guest: Station | undefined;
        laptopBehindGateway(true);
        try {
          expect(await waitFor(() => laptopOnline(), 60_000), 'a wired device has internet').toBe(true);
          const wifi = mainWifi(GW, 'radio0');
          const ssid = uciGet(GW, `${wifi}.ssid`);
          guest = await station({
            on: AP,
            ssid,
            key: uciGet(GW, `${wifi}.key`),
            bssid: apBssidOf(GW, ssid),
            leaseFrom: GW,
            gateway: GW,
            mac: '02:48:49:4c:04:02',
            holdSec: 300
          });
          const g = guest;
          expect(await waitFor(() => g.online(), 60_000), 'a Wi-Fi client has internet').toBe(true);
        } finally {
          await guest?.leave();
          laptopBehindGateway(false);
        }
      }
      checkGone(ip, settings);
      checkLeftovers(ip);

      sh(ip, 'apk update >/dev/null 2>&1; apk add --upgrade flux-full flux-mesh 2>&1 | tail -3', 300_000);
      for (const n of ['flux', 'flux-full', 'flux-mesh']) expect(installedNames(ip)).toContain(n);
      expect(await waitFor(() => trySh(ip, 'ubus list flux.mesh') === 'flux.mesh', 60_000)).toBe(true);
      const p = await page(ip);
      for (const id of ['overview', 'devices', 'main-wi-fi', 'beacons']) {
        await openRoute(p, id);
        await expect(p.locator('.main h1').first()).toBeVisible();
      }
      expect(ubus<{ role: string }>(ip, 'flux.mesh', 'status').role, 'it starts new').toBe('standalone');
      expect(runningAps(ip)).toBe(kept.aps);
      expect(hasInternet(ip)).toBe(true);
      await p.context().close();
    } finally {
      await rebuild(kept);
    }
  }
  proofBoth('LIFE-04', 'access point: Wi-Fi, address and internet work on after the removal');
  proofBoth('LIFE-04', 'Gateway: internet, Wi-Fi and DHCP work on after the removal');
  proofBoth('LIFE-04', 'cron lines, start-up scripts, firewall include and rpcd methods of Flux are gone');
  proofBoth('LIFE-04', 'installed again it is a working router with Flux');
  if (test.info().errors.length === 0) proofBoth('LIFE-04', 'what stays in /etc/flux is what the documentation says');
});
