// Every package the Software page offers, on the router under test: install from its card, see that it runs, remove it
// (SW-07; on an access point also EQ-PKG-ADP / EQ-PKG-MON). What is already installed belongs to the owner: it is not
// touched and must be the same at the end.
import { expect, test, type Page } from '@playwright/test';
import { FEATURE_APPS, featureAppsFor } from '../../src/lib/software';
import { DUT, ON_AP, expectColumn, rowId } from './lib/dut';
import { dropPackages, hasPackage, packageState } from './lib/packages';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.beforeAll(() => expectColumn());

/** How each program shows that it works: a daemon runs, or a tool answers. Read on the router after the install. */
const WORKS: Record<string, string> = {
  'sqm-scripts': '[ -x /usr/lib/sqm/run.sh ] && command -v tc',
  'ddns-scripts': '/usr/lib/ddns/dynamic_dns_updater.sh -V 2>&1 | grep -i version',
  'miniupnpd-nftables': 'pidof miniupnpd || { [ -x /etc/init.d/miniupnpd ] && command -v miniupnpd; }',
  mwan3: 'mwan3 status 2>&1 | grep -i interface',
  tailscale: 'tailscale version',
  'wireguard-tools': 'wg --version',
  adblock: '/etc/init.d/adblock status 2>&1 | grep -i adblock',
  banip: '/etc/init.d/banip status 2>&1 | grep -i banip',
  adguardhome: 'AdGuardHome --version || /usr/bin/AdGuardHome --version',
  vnstat2: 'vnstat --version',
  nlbwmon: 'pidof nlbwmon',
  curl: 'curl --version',
  'speedtest-netperf': 'command -v speedtest-netperf.sh && command -v netperf',
  iperf3: 'iperf3 --version',
  'ksmbd-server': 'command -v ksmbd.mountd && ls /lib/modules/$(uname -r)/ksmbd.ko',
  minidlna: 'minidlnad -V',
  pbr: '/etc/init.d/pbr version'
};
const main = (page: Page) => page.locator('.main');
const card = (page: Page, label: string) =>
  main(page)
    .locator('.appcard')
    .filter({ has: page.locator('.appname > span').first().getByText(label, { exact: true }) });

test(`@mutate @pkgall SW-07 ${ON_AP ? rowId('EQ-PKG') : ''} every offered package installs, runs and goes again`, async ({
  page
}) => {
  test.setTimeout(3_600_000);
  expect(uciChanges(DUT)).toBe('');
  const before = packageState(DUT);
  const configs = configSnapshot(DUT);
  const versions = sh(DUT, 'apk list -I 2>/dev/null | sort');
  const adopted = ON_AP && uciGet(DUT, 'flux.mesh.mode') === 'adopt';
  const offered = featureAppsFor(adopted);
  for (const a of FEATURE_APPS) expect(WORKS[a.pkg], `a check for ${a.pkg}`).toBeTruthy();

  await signIn(page, DUT);
  const open = async () => {
    await openRoute(page, 'software');
    await expect(main(page).getByRole('heading', { name: /^Router Features/ })).toBeVisible({ timeout: 60_000 });
  };
  await open();
  const shown = (await main(page).locator('.appcard .appname > span:first-child').allInnerTexts()).map((s) => s.trim());
  expect(shown, 'the cards of this kind of router').toEqual(offered.map((a) => a.label));
  if (ON_AP)
    proof(
      rowId('EQ-PKG'),
      adopted
        ? 'packages of pages the Gateway manages are not offered here'
        : 'the same packages are offered as on the Gateway'
    );

  const added = offered.filter((a) => !hasPackage(DUT, a.pkg));
  console.log(
    `there before, not touched: ${offered
      .filter((a) => hasPackage(DUT, a.pkg))
      .map((a) => a.pkg)
      .join(' ')}`
  );
  expect(added.length, 'something to install').toBeGreaterThan(0);
  const left: string[] = [];
  for (const app of added) {
    await test.step(app.pkg, async () => {
      try {
        const c = card(page, app.label);
        await expect(c).toContainText('Available');
        await c.getByRole('button', { name: `Install ${app.pkg}`, exact: true }).click();
        expect(await waitFor(() => hasPackage(DUT, app.pkg), 300_000, 4000), `${app.pkg} is installed`).toBe(true);
        // A package with a plugin for the management service signs the browser out; that is said and is fine.
        await expect(page.locator('.toast-msg').first()).toBeVisible({ timeout: 90_000 });
        await page.waitForTimeout(3000);
        await signIn(page, DUT);
        await open();
        await expect(card(page, app.label)).toContainText('Installed', { timeout: 60_000 });
        await expect(card(page, app.label).getByRole('button', { name: 'Open ›' })).toBeVisible();
        const works = () => (trySh(DUT, WORKS[app.pkg]!, 30_000) ?? '') !== '';
        expect(await waitFor(works, 60_000, 4000), `${app.pkg} works`).toBe(true);
        expect(trySh(DUT, 'ping -c1 -W3 9.9.9.9 >/dev/null 2>&1 && echo ok'), 'the internet still works').toBe('ok');

        await main(page).getByRole('searchbox', { name: 'Search packages' }).fill(app.pkg);
        await main(page)
          .locator('.tbl-desktop tr')
          .filter({ has: page.locator('b', { hasText: new RegExp(`^${app.pkg}$`) }) })
          .getByRole('button', { name: 'Remove' })
          .click();
        await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
        expect(await waitFor(() => !hasPackage(DUT, app.pkg), 180_000, 4000), `${app.pkg} is gone`).toBe(true);
        await page.waitForTimeout(3000);
        await signIn(page, DUT);
        await open();
        await expect(card(page, app.label)).toContainText('Available', { timeout: 60_000 });
        expect(sh(DUT, 'cat /etc/apk/world'), `world after ${app.pkg}`).toBe(before.world);
        const rest = changedConfigs(configs, configSnapshot(DUT));
        if (rest.length) left.push(`${app.pkg}: ${rest.join(', ')}`);
      } finally {
        dropPackages(before, [app.pkg]);
      }
    });
  }
  expect(sh(DUT, 'apk list -I 2>/dev/null | sort'), 'the same packages in the same versions').toBe(versions);
  proof('SW-07', 'every offered package installs from its page and the page then shows it as installed');
  proof('SW-07', 'it runs or answers afterwards');
  proof('SW-07', 'the page shows Not installed again');
  proof('SW-07', 'packages that were there before stay untouched');
  if (ON_AP)
    proof(rowId('EQ-PKG'), 'one offered package is installed and removed here on the same path as on the Gateway');
  // Last, so one package that leaves a settings file behind does not hide the others.
  expect(left, 'settings that stay after Remove').toEqual([]);
  proof('SW-07', 'Remove takes it away; world and /etc/config are as before');
  if (ON_AP) {
    proof(rowId('EQ-PKG'), 'world and /etc/config are as before');
  }
});
